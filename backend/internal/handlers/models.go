package handlers

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"api-key-rotator/backend/internal/egress"
	"api-key-rotator/backend/internal/logger"
	"api-key-rotator/backend/internal/models"
	"api-key-rotator/backend/internal/services"
	"api-key-rotator/backend/internal/utils"

	"github.com/gin-gonic/gin"
)

// ModelInfo 是从上游模型列表接口规范化后的一项。
// ContextWindow 为 nil 表示上游没有返回上下文窗口等元数据, 前端显示为空。
type ModelInfo struct {
	ID            string `json:"id"`
	Name          string `json:"name,omitempty"`
	ContextWindow *int64 `json:"context_window,omitempty"`
}

// maxModelListBody 限制上游模型列表响应体的读取长度, 避免异常上游把内存打爆。
const maxModelListBody = 8 << 20 // 8 MiB

// maxModelPages 是翻页的安全上限, 防止上游给出一个永不结束的 cursor 时无限循环。
const maxModelPages = 20

// errModelListParse 表示上游返回了内容但无法解析成模型列表。
// 这不是 Key 的问题, 不应该换 Key 重试。
var errModelListParse = errors.New("model list parse error")

// ListConfigModels 处理 GET /admin/proxy-configs/:id/models。
// 它用该 LLM 代理配置的 Key 池, 向上游提供商的模型列表接口拉取模型清单。
func (h *ManagementHandler) ListConfigModels(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return
	}

	var proxyConfig models.ProxyConfig
	if err := h.dbRepo.GetDB().Preload("APIKeys").First(&proxyConfig, int32(id)).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}

	if !strings.EqualFold(proxyConfig.ConfigType, "LLM") {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Model listing is only available for LLM services"})
		return
	}

	list, err := h.fetchUpstreamModels(&proxyConfig)
	if err != nil {
		logger.Errorf("Failed to list models for config %d (%s): %v", proxyConfig.ID, proxyConfig.Slug, err)
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}

	if list == nil {
		list = []ModelInfo{}
	}
	c.JSON(http.StatusOK, list)
}

// resolveAPIFormat 返回配置的 api_format, 缺省为 openai_compatible。
func resolveAPIFormat(proxyConfig *models.ProxyConfig) string {
	if proxyConfig.APIFormat != nil && strings.TrimSpace(*proxyConfig.APIFormat) != "" {
		return strings.TrimSpace(*proxyConfig.APIFormat)
	}
	return "openai_compatible"
}

// fetchUpstreamModels 用配置的 Key 池请求上游模型列表接口, 失败时按 Key 轮换重试。
// 具体端点、所需请求头、分页方式和响应形状由 modelProvider 决定, 因此新增提供商
// 只需要在 model_providers.go 里加一个实现, 不需要改这里。
func (h *ManagementHandler) fetchUpstreamModels(proxyConfig *models.ProxyConfig) ([]ModelInfo, error) {
	apiFormat := resolveAPIFormat(proxyConfig)

	if len(services.ActiveAPIKeys(proxyConfig)) == 0 {
		return nil, fmt.Errorf("no active API keys for this service")
	}

	provider := modelProviderFor(apiFormat)

	base := ""
	if proxyConfig.TargetBaseURL != nil {
		base = *proxyConfig.TargetBaseURL
	}
	modelsEndpoint, err := provider.ModelsURL(base)
	if err != nil {
		return nil, err
	}

	// 没有配置 Key 注入位置时无法调用上游, 直接报错而不是发一个必然 401 的请求。
	keyName, keyLocation := services.ResolveUpstreamKeyTarget(proxyConfig, apiFormat)
	if keyName == "" || keyLocation == "" {
		return nil, fmt.Errorf("no API key injection location configured for this service")
	}

	rotator := services.NewKeyRotator(h.cfg, h.cacheClient, fmt.Sprintf("Model list for '%s'", proxyConfig.Slug))

	tried := make(map[string]bool)
	var lastErr error

	for {
		selected, err := rotator.Next(proxyConfig, tried)
		if err != nil {
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, err
		}
		tried[selected.KeyValue] = true

		// 每次尝试都重建请求对象: 上一次失败的 Key 可能已经写进了请求头/查询参数。
		target := &services.TargetRequest{
			Method:  http.MethodGet,
			URL:     modelsEndpoint,
			Headers: map[string]string{"Accept": "application/json"},
			Params:  map[string]string{},
		}
		for name, value := range provider.Headers() {
			target.Headers[name] = value
		}
		for name, value := range provider.DefaultParams() {
			target.Params[name] = value
		}
		services.ApplyUpstreamHeaders(target, proxyConfig, h.cfg)
		services.InjectUpstreamKey(target, proxyConfig, apiFormat, selected.KeyValue)

		ep := h.egress.Pick(egress.AffinityKey(proxyConfig.Slug, selected.KeyValue))
		client := newUpstreamHTTPClient(h.cfg.ProxyTimeout, ep.ProxyURL())

		list, status, body, err := h.fetchModelPages(client, provider, target, ep)
		if err != nil {
			if errors.Is(err, errModelListParse) {
				// 上游确实响应了, 只是形状不认识: 换 Key 也修不好。
				return nil, err
			}
			logger.Warningf("Model list for '%s': request failed for key %s: %v",
				proxyConfig.Slug, utils.MaskAPIKeyDefault(selected.KeyValue), err)
			lastErr = err
			continue
		}

		if status >= 200 && status < 300 {
			return list, nil
		}

		if status == http.StatusTooManyRequests {
			markUpstreamRateLimited(rotator, proxyConfig.ID, proxyConfig.Slug, selected.KeyValue, nil, body)
		}
		if status == http.StatusPaymentRequired {
			rotator.MarkCreditsExhausted(proxyConfig.ID, selected.KeyValue, 0)
		}
		if services.IsRetryableStatus(status) {
			lastErr = fmt.Errorf("upstream returned %d: %s", status, truncateForLog(body, 256))
			logger.Warningf("Model list for '%s': upstream returned %d for key %s, trying next key",
				proxyConfig.Slug, status, utils.MaskAPIKeyDefault(selected.KeyValue))
			continue
		}

		return nil, fmt.Errorf("upstream returned %d: %s", status, truncateForLog(body, 256))
	}
}

// fetchModelPages 用同一个 Key 拉取所有分页, 返回合并去重后的模型清单。
// status 为最后一次上游状态码; 网络错误通过 error 返回, 非 2xx 通过 status/body 返回。
func (h *ManagementHandler) fetchModelPages(client *http.Client, provider modelProvider, target *services.TargetRequest, ep *egress.Endpoint) ([]ModelInfo, int, []byte, error) {
	models := make([]ModelInfo, 0)
	seen := make(map[string]bool)
	cursorParam := provider.CursorParam()

	for page := 0; page < maxModelPages; page++ {
		body, status, err := doUpstreamModelRequest(client, target, h.cfg.ProxyTimeout)
		if err != nil {
			h.egress.Report(ep, egress.OutcomeNetworkError)
			return nil, 0, nil, err
		}
		h.egress.Report(ep, egressOutcome(status))

		if status < 200 || status >= 300 {
			return nil, status, body, nil
		}

		parsed, perr := provider.ParsePage(body)
		if perr != nil {
			return nil, status, body, fmt.Errorf("%w: %v", errModelListParse, perr)
		}
		for _, m := range parsed.Models {
			if seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			models = append(models, m)
		}

		if cursorParam == "" || parsed.Next == "" {
			return models, status, body, nil
		}
		target.Params[cursorParam] = parsed.Next
	}

	// 安全阀: 到达页数上限就返回已经拿到的部分, 不无限翻页。
	return models, http.StatusOK, nil, nil
}

// doUpstreamModelRequest 执行单次上游模型列表请求, 返回响应体与状态码。
func doUpstreamModelRequest(client *http.Client, target *services.TargetRequest, timeoutSeconds int) ([]byte, int, error) {
	targetURL, err := url.Parse(target.URL)
	if err != nil {
		return nil, 0, fmt.Errorf("invalid target URL: %w", err)
	}

	if len(target.Params) > 0 {
		query := targetURL.Query()
		for key, value := range target.Params {
			query.Set(key, value)
		}
		targetURL.RawQuery = query.Encode()
	}

	req, err := http.NewRequest(target.Method, targetURL.String(), nil)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to create request: %w", err)
	}
	for key, value := range target.Headers {
		req.Header.Set(key, value)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()
	wrapUpstreamBody(resp, timeoutSeconds)

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxModelListBody))
	if err != nil {
		return nil, resp.StatusCode, fmt.Errorf("failed to read upstream response: %w", err)
	}

	return body, resp.StatusCode, nil
}
