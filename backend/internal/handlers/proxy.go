package handlers

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"api-key-rotator/backend/internal/config"
	"api-key-rotator/backend/internal/egress"
	"api-key-rotator/backend/internal/infrastructure/cache"
	"api-key-rotator/backend/internal/logger"
	"api-key-rotator/backend/internal/models"
	"api-key-rotator/backend/internal/services"
	"api-key-rotator/backend/internal/utils"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// ProxyHandler 通用代理处理器
type ProxyHandler struct {
	cfg         *config.Config
	db          *gorm.DB
	cacheClient cache.CacheInterface
	egress      *egress.Manager
}

// NewProxyHandler 创建通用代理处理器实例
func NewProxyHandler(cfg *config.Config, db *gorm.DB, cacheClient cache.CacheInterface) *ProxyHandler {
	return &ProxyHandler{
		cfg:         cfg,
		db:          db,
		cacheClient: cacheClient,
		egress:      egress.New(cfg),
	}
}

// HandleGenericProxy 处理通用代理请求
func (h *ProxyHandler) HandleGenericProxy(c *gin.Context) {
	slug := strings.TrimPrefix(c.Param("slug"), "/")

	// 提取服务标识符（第一个路径段）
	parts := strings.SplitN(slug, "/", 2)
	serviceSlug := parts[0]

	if err := services.ValidateSlug(serviceSlug); err != nil {
		logger.Warningf("Bad Request for slug '%s': %v", serviceSlug, err)
		c.JSON(http.StatusBadRequest, gin.H{"detail": err.Error()})
		return
	}

	handler := services.NewBaseProxyHandler(h.cfg, h.db, h.cacheClient, c, serviceSlug, "")

	targetRequest, proxyConfig, err := h.prepareGenericRequest(handler)
	if err != nil {
		logger.Warningf("Bad Request for slug '%s': %v", serviceSlug, err)
		c.JSON(http.StatusBadRequest, gin.H{"detail": err.Error()})
		return
	}

	// 将完整的路径传递给转发函数
	c.Set("fullPath", slug)

	// 转发请求，传入proxyConfig以支持 429 时换 Key 重试
	if err := h.forwardRequest(c, targetRequest, proxyConfig); err != nil {
		logger.Errorf("An unexpected error occurred in GenericApiProxyHandler for slug '%s': %v", serviceSlug, err)
		if c.Writer.Written() {
			c.Abort()
			return
		}
		// Headers copied from the upstream response may still be buffered (for
		// example Content-Encoding: gzip). They do not describe our JSON error.
		c.Writer.Header().Del("Content-Encoding")
		c.Writer.Header().Del("Content-Length")
		if errors.Is(err, ErrUpstreamBodyTimeout) {
			c.JSON(http.StatusGatewayTimeout, gin.H{"detail": "Gateway Timeout"})
			return
		}
		c.JSON(http.StatusBadGateway, gin.H{"detail": "Bad Gateway"})
		return
	}
}

// prepareGenericRequest 准备通用代理请求，返回TargetRequest和ProxyConfig
func (h *ProxyHandler) prepareGenericRequest(handler *services.BaseProxyHandler) (*services.TargetRequest, *models.ProxyConfig, error) {
	// 1. 认证 (只支持Header)
	proxyKeyHeader := handler.C.GetHeader("X-Proxy-Key")
	validKeys := h.cfg.GetGlobalProxyKeys()
	isValidKey := false
	for _, key := range validKeys {
		if proxyKeyHeader == key {
			isValidKey = true
			break
		}
	}
	if !isValidKey {
		return nil, nil, fmt.Errorf("invalid or missing X-Proxy-Key header")
	}

	// 2. 加载配置
	var proxyConfig models.ProxyConfig
	if err := h.db.Preload("APIKeys").Where("slug = ? AND is_active = ? AND config_type = ?", handler.Slug, true, "GENERIC").First(&proxyConfig).Error; err != nil {
		return nil, nil, fmt.Errorf("generic service configuration with slug '%s' not found or inactive", handler.Slug)
	}

	apiFormat := genericAPIFormat(&proxyConfig)

	// 3. 方法校验。ElevenLabs preset 支持任意 HTTP method (GET/POST/PATCH/DELETE);
	//    普通 generic 配置仍要求配置里的固定 method 与请求一致。
	if apiFormat != "elevenlabs" {
		if proxyConfig.Method == nil || strings.ToUpper(handler.C.Request.Method) != strings.ToUpper(*proxyConfig.Method) {
			return nil, nil, fmt.Errorf("method Not Allowed. This path only accepts %s, but received %s",
				strings.ToUpper(*proxyConfig.Method), strings.ToUpper(handler.C.Request.Method))
		}
	}

	// 4. 校验密钥池 (没有可用的 Key 时没必要继续往下走)
	if len(services.ActiveAPIKeys(&proxyConfig)) == 0 {
		return nil, nil, fmt.Errorf("no active API keys for generic service '%s'", proxyConfig.Slug)
	}

	// 5. 处理请求头
	// 移除所有可能承载代理密钥的头部，避免客户端的代理密钥泄漏到上游。
	// LLM 适配器已经做了同样的处理 (authorization / x-api-key / ...), 通用路径必须对齐。
	headersToRemove := []string{"x-proxy-key", "authorization", "x-api-key", "xi-api-key", "x-goog-api-key", "x-anthropic-api-key"}
	if proxyConfig.APIKeyLocation != nil && strings.EqualFold(strings.TrimSpace(*proxyConfig.APIKeyLocation), "header") &&
		proxyConfig.APIKeyName != nil && strings.TrimSpace(*proxyConfig.APIKeyName) != "" {
		headersToRemove = append(headersToRemove, strings.TrimSpace(*proxyConfig.APIKeyName))
	}
	headers := utils.FilterRequestHeaders(handler.C.Request.Header, headersToRemove)

	// 6. 处理查询参数
	// 剔除配置里声明的上游 Key 参数名，以及值恰好是代理密钥的参数
	// (客户端可能把凭据放在 ?key= 或任意参数名里)，避免泄漏到上游。
	// 真实的上游 Key 由 forwardRequest 统一注入。
	globalProxyKeys := h.cfg.GetGlobalProxyKeys()
	isProxyKey := func(v string) bool {
		for _, k := range globalProxyKeys {
			if k != "" && k == v {
				return true
			}
		}
		return false
	}
	params := make(map[string]string)
	for key, values := range handler.C.Request.URL.Query() {
		if len(values) == 0 {
			continue
		}
		// 剔除配置声明的上游 Key 参数名 (客户端可能塞了代理密钥)
		if proxyConfig.APIKeyLocation != nil && strings.EqualFold(strings.TrimSpace(*proxyConfig.APIKeyLocation), "query") &&
			proxyConfig.APIKeyName != nil && strings.EqualFold(key, strings.TrimSpace(*proxyConfig.APIKeyName)) {
			continue
		}
		// 只剔除值确实是代理密钥的参数，避免误伤上游合法的同名参数
		leakedProxyKey := false
		for _, value := range values {
			if isProxyKey(value) {
				leakedProxyKey = true
				break
			}
		}
		if leakedProxyKey {
			continue
		}
		params[key] = values[0]
	}

	// 7. 读取请求体
	body, err := io.ReadAll(handler.C.Request.Body)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to read request body: %w", err)
	}

	targetURL := ""
	if proxyConfig.TargetURL != nil {
		targetURL = strings.TrimSpace(*proxyConfig.TargetURL)
	}
	if targetURL == "" && apiFormat == "elevenlabs" {
		targetURL = "https://api.elevenlabs.io"
	}
	if targetURL == "" {
		return nil, nil, fmt.Errorf("target URL is not configured for generic service '%s'", proxyConfig.Slug)
	}

	return &services.TargetRequest{
		Method:  handler.C.Request.Method,
		URL:     targetURL,
		Headers: headers,
		Params:  params,
		Body:    body,
	}, &proxyConfig, nil
}

// genericAPIFormat returns the provider preset/api format for a GENERIC config.
// Ordinary generic configs have no api_format and keep the legacy behavior.
func genericAPIFormat(proxyConfig *models.ProxyConfig) string {
	if proxyConfig != nil && proxyConfig.APIFormat != nil {
		// GORM's column default is "openai_compatible", so existing GENERIC
		// rows may carry that value even though they are plain generic configs.
		// Only provider presets that we explicitly support change behavior.
		switch format := strings.ToLower(strings.TrimSpace(*proxyConfig.APIFormat)); format {
		case "elevenlabs":
			return format
		}
	}
	return "generic"
}

// forwardRequest 转发请求到目标服务器
// 上游返回 429/401/403 时自动换下一个 Key 重试，直到所有可用 Key 都试过一遍
func (h *ProxyHandler) forwardRequest(c *gin.Context, target *services.TargetRequest, proxyConfig *models.ProxyConfig) error {
	// Final credential scrub shared with the LLM path. Keep this before
	// ApplyUpstreamHeaders/InjectUpstreamKey so legitimate upstream headers
	// added by the configuration are not removed.
	if h.cfg != nil {
		services.RedactTargetCredentials(target, h.cfg.GetGlobalProxyKeys())
	}

	// client is created per attempt below, after the egress endpoint is chosen.

	rotator := services.NewKeyRotator(h.cfg, h.cacheClient, fmt.Sprintf("Generic Proxy for '%s'", proxyConfig.Slug))

	// 合并配置里的额外请求头 (例如自定义 User-Agent 绕过上游 WAF)，并保证带一个像样的 UA
	services.ApplyUpstreamHeaders(target, proxyConfig, h.cfg)

	// 没有配置注入位置时，换 Key 对上游请求没有任何影响，只尝试一次
	apiFormat := genericAPIFormat(proxyConfig)
	keyName, keyLocation := services.ResolveUpstreamKeyTarget(proxyConfig, apiFormat)
	injectEnabled := keyName != "" && keyLocation != ""

	// tried 记录本次请求已经用过的 Key，保证不会重复尝试同一个 Key
	tried := make(map[string]bool)
	var lastRetryable *services.BufferedResponse
	var lastNetworkErr error

	// wafRetried 记录是否已经用兜底 UA 重试过 (WAF 拦截与 Key 无关, 重试一次就够)
	wafRetried := false

	for {
		selected, err := rotator.Next(proxyConfig, tried)
		if err != nil {
			if errors.Is(err, services.ErrNoAvailableKey) {
				return h.writeExhaustedResponse(c, rotator, proxyConfig, lastRetryable, lastNetworkErr)
			}
			return err
		}
		tried[selected.KeyValue] = true

		// 每次尝试都重新注入 Key：首次请求与重试走的是同一段注入逻辑，位置绝不会不一致
		services.InjectUpstreamKey(target, proxyConfig, apiFormat, selected.KeyValue)
		logger.Infof("Generic slug '%s': using upstream key (masked): %s",
			proxyConfig.Slug, utils.MaskAPIKeyDefault(selected.KeyValue))

		ep := h.egress.Pick(egress.AffinityKey(proxyConfig.Slug, selected.KeyValue))
		client := newUpstreamHTTPClient(h.cfg.ProxyTimeout, ep.ProxyURL())

		resp, err := h.doGenericUpstreamRequest(c, client, target)
		if err != nil {
			h.egress.Report(ep, egress.OutcomeNetworkError)
			logger.Errorf("Generic slug '%s': upstream request failed for key %s: %v",
				proxyConfig.Slug, utils.MaskAPIKeyDefault(selected.KeyValue), err)
			lastNetworkErr = err
			// 瞬时拨号/网络错误: 标记该 Key 已尝试并继续尝试下一个 Key
			if !injectEnabled {
				return err
			}
			continue
		}
		h.egress.Report(ep, egressOutcome(resp.StatusCode))

		if !services.IsRetryableStatus(resp.StatusCode) {
			return h.writeGenericResponse(c, resp)
		}

		// 可重试状态：先读完响应体并关闭连接（避免连接泄漏），再换下一个 Key 重试。
		// 注意此时尚未向客户端写入任何内容，重试是安全的。
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, services.MaxBufferedErrorBody))
		resp.Body.Close()
		if readErr != nil {
			// A stalled/truncated error body is a gateway failure, not a valid
			// retryable response. Do not cache partial bytes as the final body.
			logger.Errorf("Generic slug '%s': failed to read upstream %d response body for key %s: %v",
				proxyConfig.Slug, resp.StatusCode, utils.MaskAPIKeyDefault(selected.KeyValue), readErr)
			lastNetworkErr = readErr
			if resp.StatusCode == http.StatusTooManyRequests {
				rotator.MarkRateLimited(proxyConfig.ID, selected.KeyValue, 0)
			}
			if resp.StatusCode == http.StatusPaymentRequired {
				rotator.MarkCreditsExhausted(proxyConfig.ID, selected.KeyValue, 0)
			}
			if !injectEnabled {
				return readErr
			}
			continue
		}
		lastRetryable = &services.BufferedResponse{StatusCode: resp.StatusCode, Header: resp.Header, Body: body}

		if resp.StatusCode == http.StatusTooManyRequests {
			// 429：让这个 Key 冷却一段时间，后续请求优先使用其它 Key
			markUpstreamRateLimited(rotator, proxyConfig.ID, proxyConfig.Slug, selected.KeyValue, resp.Header, body)
		} else if resp.StatusCode == http.StatusPaymentRequired {
			// 402：账号额度/付款问题 (ElevenLabs insufficient_credits 等)。
			// 这不是普通限流，给一个更长的自愈冷却后换下一个账号的 Key。
			rotator.MarkCreditsExhausted(proxyConfig.ID, selected.KeyValue, 0)
		} else if services.LooksLikeBlockPage(resp.StatusCode, body) {
			// 403/401 且响应体不是 JSON: 这是 WAF/CDN 拦截，不是 Key 的问题
			logger.Errorf("Generic slug '%s': upstream returned %d with a non-JSON body, this looks like a WAF/CDN block rather than a bad key; set extra_headers (e.g. 'User-Agent: ...') for this config. Response: %s",
				proxyConfig.Slug, resp.StatusCode, truncateForLog(body, 256))

			// 拦截多半来自客户端的 UA 指纹: 先用兜底 UA 把同一个 Key 再试一次
			if !wafRetried && h.cfg.UpstreamWAFRetry && services.ApplySafeUserAgent(target, h.cfg) {
				wafRetried = true
				logger.Warningf("Generic slug '%s': retrying the same upstream key with a fallback User-Agent after a WAF/CDN block",
					proxyConfig.Slug)

				resp, err = h.doGenericUpstreamRequest(c, client, target)
				if err != nil {
					h.egress.Report(ep, egress.OutcomeNetworkError)
					return err
				}
				h.egress.Report(ep, egressOutcome(resp.StatusCode))
				if !services.IsRetryableStatus(resp.StatusCode) {
					return h.writeGenericResponse(c, resp)
				}

				body, readErr = io.ReadAll(io.LimitReader(resp.Body, services.MaxBufferedErrorBody))
				resp.Body.Close()
				if readErr != nil {
					return fmt.Errorf("failed to read upstream %d response body: %w", resp.StatusCode, readErr)
				}
				lastRetryable = &services.BufferedResponse{StatusCode: resp.StatusCode, Header: resp.Header, Body: body}
				if resp.StatusCode == http.StatusTooManyRequests {
					markUpstreamRateLimited(rotator, proxyConfig.ID, proxyConfig.Slug, selected.KeyValue, resp.Header, body)
				} else if resp.StatusCode == http.StatusPaymentRequired {
					rotator.MarkCreditsExhausted(proxyConfig.ID, selected.KeyValue, 0)
				}
			}
		}

		logger.Warningf("Generic slug '%s': upstream returned %d for key %s, trying next key",
			proxyConfig.Slug, resp.StatusCode, utils.MaskAPIKeyDefault(selected.KeyValue))

		if !injectEnabled {
			break
		}
	}

	return h.writeExhaustedResponse(c, rotator, proxyConfig, lastRetryable, lastNetworkErr)
}

// writeExhaustedResponse 在所有 Key 都试过之后写回响应：
// 优先回写最后一次上游响应（保留真实错误信息），并带上 Retry-After 提示客户端何时重试。
// 如果所有尝试都是网络错误且没有任何上游响应，则返回 502/504，而不是误导性的 429。
func (h *ProxyHandler) writeExhaustedResponse(c *gin.Context, rotator *services.KeyRotator,
	proxyConfig *models.ProxyConfig, lastRetryable *services.BufferedResponse,
	lastNetworkErr error) error {

	if lastRetryable == nil && lastNetworkErr != nil {
		return lastNetworkErr
	}

	if retryAfter := rotator.ShortestCooldown(proxyConfig); retryAfter > 0 {
		c.Header("Retry-After", strconv.Itoa(retryAfterSeconds(retryAfter)))
	}

	if lastRetryable != nil {
		return h.writeGenericResponse(c, lastRetryable.HTTPResponse())
	}

	logger.Errorf("Generic slug '%s': no API key available to serve the request", proxyConfig.Slug)
	c.JSON(http.StatusTooManyRequests, gin.H{"detail": "All API keys are rate limited, please try again later"})
	return nil
}

// truncateForLog 把响应体裁剪成适合打进日志的一行文本 (拦截页通常是 HTML)
func truncateForLog(body []byte, limit int) string {
	text := strings.ReplaceAll(string(body), "\r", "")
	text = strings.ReplaceAll(text, "\n", " ")
	text = strings.TrimSpace(text)
	if len(text) > limit {
		text = text[:limit] + "...(truncated)"
	}
	return text
}

// retryAfterSeconds 把等待时长换算成 Retry-After 响应头需要的秒数 (向上取整，至少 1 秒)
func retryAfterSeconds(duration time.Duration) int {
	seconds := int(duration / time.Second)
	if duration%time.Second != 0 {
		seconds++
	}
	if seconds < 1 {
		seconds = 1
	}
	return seconds
}

// doGenericUpstreamRequest 执行单次上游 HTTP 请求，不写回客户端，供重试循环调用
func (h *ProxyHandler) doGenericUpstreamRequest(c *gin.Context, client *http.Client, target *services.TargetRequest) (*http.Response, error) {
	// 构建目标URL
	targetURL, err := url.Parse(target.URL)
	if err != nil {
		return nil, fmt.Errorf("invalid target URL: %w", err)
	}

	// 获取完整路径并处理
	fullPath, _ := c.Get("fullPath")
	requestPath := fullPath.(string)

	// 提取除了服务标识符之外的路径部分
	parts := strings.SplitN(requestPath, "/", 2)
	if len(parts) > 1 {
		requestPath = parts[1]
	} else {
		requestPath = ""
	}

	// 如果目标URL没有以"/"结尾且请求路径不为空，则添加"/"
	if requestPath != "" {
		if !strings.HasSuffix(targetURL.Path, "/") && !strings.HasPrefix(requestPath, "/") {
			targetURL.Path += "/"
		}
		targetURL.Path += requestPath
	}

	// 添加查询参数
	if len(target.Params) > 0 {
		query := targetURL.Query()
		for key, value := range target.Params {
			query.Set(key, value)
		}
		targetURL.RawQuery = query.Encode()
	}

	// 创建HTTP请求
	req, err := http.NewRequest(target.Method, targetURL.String(), bytes.NewReader(target.Body))
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	// 设置请求头
	for key, value := range target.Headers {
		req.Header.Set(key, value)
	}

	logger.Infof("Forwarding request to: %s %s (User-Agent: %q)", req.Method, req.URL.String(), req.Header.Get("User-Agent"))

	// 发送请求
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to send request: %w", err)
	}

	timeoutSeconds := 0
	if h.cfg != nil {
		timeoutSeconds = h.cfg.ProxyTimeout
	}
	wrapUpstreamBody(resp, timeoutSeconds)

	logger.Infof("Received response from target with status code: %d", resp.StatusCode)
	return resp, nil
}

// writeGenericResponse 将上游响应 (成功或最终失败) 写回客户端
func (h *ProxyHandler) writeGenericResponse(c *gin.Context, resp *http.Response) error {
	defer resp.Body.Close()

	// 过滤响应头
	filteredHeaders := utils.FilterResponseHeaders(resp.Header)

	// 设置响应头
	for key, value := range filteredHeaders {
		c.Header(key, value)
	}

	// 检查是否为流式响应
	contentType := resp.Header.Get("Content-Type")
	if strings.Contains(contentType, "text/event-stream") {
		// 流式响应
		c.Status(resp.StatusCode)
		var streamErr error
		c.Stream(func(w io.Writer) bool {
			buffer := make([]byte, 1024)
			n, err := resp.Body.Read(buffer)
			if n > 0 {
				if _, writeErr := w.Write(buffer[:n]); writeErr != nil {
					streamErr = writeErr
					return false
				}
			}
			if err != nil {
				if err != io.EOF {
					streamErr = err
					logger.Errorf("Error reading stream: %v", err)
				}
				return false
			}
			return true
		})
		return streamErr
	}

	// 普通响应：先读完整响应体再写状态码。否则 body 超时/读取失败时
	// 状态码已经被提交，外层无法再返回 502/504。
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("failed to read response body: %w", err)
	}
	c.Data(resp.StatusCode, contentType, body)

	return nil
}
