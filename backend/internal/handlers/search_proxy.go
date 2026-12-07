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

// SearchProxyHandler serves the Tavily-compatible /search/:slug/* endpoint.
//
// The client authenticates with a global proxy key (as the Tavily api_key, or
// via X-Proxy-Key); the handler rotates the real Tavily keys from the config's
// pool and swaps the credential on each attempt.
type SearchProxyHandler struct {
	cfg         *config.Config
	db          *gorm.DB
	cacheClient cache.CacheInterface
	egress      *egress.Manager
}

// NewSearchProxyHandler creates the search proxy handler.
func NewSearchProxyHandler(cfg *config.Config, db *gorm.DB, cacheClient cache.CacheInterface) *SearchProxyHandler {
	return &SearchProxyHandler{cfg: cfg, db: db, cacheClient: cacheClient, egress: egress.New(cfg)}
}

// HandleSearchProxy handles /search/:slug/*action.
func (h *SearchProxyHandler) HandleSearchProxy(c *gin.Context) {
	slug := strings.TrimPrefix(c.Param("slug"), "/")
	parts := strings.SplitN(slug, "/", 2)
	serviceSlug := parts[0]

	if err := services.ValidateSlug(serviceSlug); err != nil {
		logger.Warningf("Bad Request for search slug '%s': %v", serviceSlug, err)
		c.JSON(http.StatusBadRequest, gin.H{"detail": err.Error()})
		return
	}

	target, proxyConfig, provider, err := h.prepare(c, serviceSlug)
	if err != nil {
		logger.Warningf("Bad Request for search slug '%s': %v", serviceSlug, err)
		c.JSON(http.StatusBadRequest, gin.H{"detail": err.Error()})
		return
	}

	if err := h.forward(c, target, proxyConfig, provider); err != nil {
		logger.Errorf("An unexpected error occurred in SearchProxyHandler for slug '%s': %v", serviceSlug, err)
		if c.Writer.Written() {
			c.Abort()
			return
		}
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

// extractProxyKey reads the proxy key from Authorization: Bearer (so Tavily
// clients can use it as their api_key) or the X-Proxy-Key header.
func (h *SearchProxyHandler) extractProxyKey(c *gin.Context) string {
	if auth := c.GetHeader("Authorization"); auth != "" {
		if strings.HasPrefix(auth, "Bearer ") {
			return strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
		}
		return strings.TrimSpace(auth)
	}
	return strings.TrimSpace(c.GetHeader("X-Proxy-Key"))
}

func (h *SearchProxyHandler) prepare(c *gin.Context, serviceSlug string) (*services.TargetRequest, *models.ProxyConfig, services.SearchProvider, error) {
	proxyKey := h.extractProxyKey(c)
	valid := false
	for _, key := range h.cfg.GetGlobalProxyKeys() {
		if proxyKey != "" && proxyKey == key {
			valid = true
			break
		}
	}
	if !valid {
		return nil, nil, nil, fmt.Errorf("invalid or missing proxy key (send it as 'Authorization: Bearer <key>' or 'X-Proxy-Key')")
	}

	var proxyConfig models.ProxyConfig
	if err := h.db.Preload("APIKeys").
		Where("slug = ? AND is_active = ? AND config_type = ?", serviceSlug, true, "SEARCH").
		First(&proxyConfig).Error; err != nil {
		return nil, nil, nil, fmt.Errorf("search service configuration with slug '%s' not found or inactive", serviceSlug)
	}
	if len(services.ActiveAPIKeys(&proxyConfig)) == 0 {
		return nil, nil, nil, fmt.Errorf("no active API keys for search service '%s'", proxyConfig.Slug)
	}

	apiFormat := ""
	if proxyConfig.APIFormat != nil {
		apiFormat = *proxyConfig.APIFormat
	}
	provider := services.GetSearchProvider(apiFormat)

	base := provider.DefaultBaseURL()
	if proxyConfig.TargetBaseURL != nil && strings.TrimSpace(*proxyConfig.TargetBaseURL) != "" {
		base = strings.TrimSpace(*proxyConfig.TargetBaseURL)
	}
	base = strings.TrimRight(base, "/")

	action := strings.TrimPrefix(c.Param("action"), "/")
	finalURL := base
	if action != "" {
		// A config may point at the full endpoint (e.g. https://api.tavily.com/search)
		// instead of the host. Do not append the action twice in that case.
		if strings.HasSuffix(strings.ToLower(base), "/"+strings.ToLower(action)) {
			finalURL = base
		} else {
			finalURL = base + "/" + action
		}
	}

	// Copy query params, dropping the proxy key if the client put it there.
	globalKeys := h.cfg.GetGlobalProxyKeys()
	params := make(map[string]string)
	for key, values := range c.Request.URL.Query() {
		if len(values) == 0 {
			continue
		}
		leaked := false
		for _, value := range values {
			for _, gk := range globalKeys {
				if gk != "" && value == gk {
					leaked = true
				}
			}
		}
		if leaked {
			continue
		}
		params[key] = values[0]
	}

	headersToRemove := []string{"authorization", "x-proxy-key", "x-api-key", "x-goog-api-key", "x-anthropic-api-key"}
	headers := utils.FilterRequestHeaders(c.Request.Header, headersToRemove)

	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("failed to read request body: %w", err)
	}

	return &services.TargetRequest{
		Method:  c.Request.Method,
		URL:     finalURL,
		Headers: headers,
		Params:  params,
		Body:    body,
	}, &proxyConfig, provider, nil
}

func (h *SearchProxyHandler) forward(c *gin.Context, target *services.TargetRequest, proxyConfig *models.ProxyConfig, provider services.SearchProvider) error {
	services.ApplyUpstreamHeaders(target, proxyConfig, h.cfg)
	services.RedactTargetCredentials(target, h.cfg.GetGlobalProxyKeys())

	rotator := services.NewKeyRotator(h.cfg, h.cacheClient, fmt.Sprintf("Search Proxy for '%s'", proxyConfig.Slug))

	tried := make(map[string]bool)
	var lastRetryable *services.BufferedResponse
	var lastNetworkErr error

	for {
		selected, err := rotator.Next(proxyConfig, tried)
		if err != nil {
			if errors.Is(err, services.ErrNoAvailableKey) {
				return h.writeExhausted(c, rotator, proxyConfig, lastRetryable, lastNetworkErr)
			}
			return err
		}
		tried[selected.KeyValue] = true

		provider.InjectKey(target.Headers, selected.KeyValue)
		logger.Infof("Search slug '%s': using upstream key (masked): %s",
			proxyConfig.Slug, utils.MaskAPIKeyDefault(selected.KeyValue))

		ep := h.egress.Pick(egress.AffinityKey(proxyConfig.Slug, selected.KeyValue))
		client := newUpstreamHTTPClient(h.cfg.ProxyTimeout, ep.ProxyURL())

		resp, err := h.doRequest(client, target)
		if err != nil {
			h.egress.Report(ep, egress.OutcomeNetworkError)
			logger.Errorf("Search slug '%s': upstream request failed for key %s: %v",
				proxyConfig.Slug, utils.MaskAPIKeyDefault(selected.KeyValue), err)
			lastNetworkErr = err
			continue
		}
		h.egress.Report(ep, egressOutcome(resp.StatusCode))

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return h.writeResponse(c, resp)
		}

		body, readErr := io.ReadAll(io.LimitReader(resp.Body, services.MaxBufferedErrorBody))
		resp.Body.Close()
		if readErr != nil {
			lastNetworkErr = readErr
			continue
		}

		class := provider.Classify(resp.StatusCode, resp.Header, body)
		if !class.Retryable() {
			// Client errors (400/422) and everything else: return unchanged.
			return h.writeResponse(c, &http.Response{
				StatusCode: resp.StatusCode,
				Header:     resp.Header,
				Body:       io.NopCloser(bytes.NewReader(body)),
			})
		}

		lastRetryable = &services.BufferedResponse{StatusCode: resp.StatusCode, Header: resp.Header, Body: body}

		switch class.Class {
		case services.SearchErrorCreditsExhausted:
			// Out of credits: park until SEARCH_EXHAUSTED_COOLDOWN_SECONDS.
			rotator.MarkExhausted(proxyConfig.ID, selected.KeyValue, 0)
		case services.SearchErrorTransient:
			rotator.MarkRateLimited(proxyConfig.ID, selected.KeyValue, class.Wait)
		case services.SearchErrorBadKey:
			rotator.MarkRateLimited(proxyConfig.ID, selected.KeyValue, 0)
		}

		logger.Warningf("Search slug '%s': upstream returned %d for key %s, trying next key",
			proxyConfig.Slug, resp.StatusCode, utils.MaskAPIKeyDefault(selected.KeyValue))
	}
}

func (h *SearchProxyHandler) writeExhausted(c *gin.Context, rotator *services.KeyRotator,
	proxyConfig *models.ProxyConfig, lastRetryable *services.BufferedResponse, lastNetworkErr error) error {

	if lastRetryable == nil && lastNetworkErr != nil {
		return lastNetworkErr
	}

	if retryAfter := rotator.ShortestCooldown(proxyConfig); retryAfter > 0 {
		c.Header("Retry-After", strconv.Itoa(retryAfterSeconds(retryAfter)))
	}

	if lastRetryable != nil {
		return h.writeResponse(c, lastRetryable.HTTPResponse())
	}

	logger.Errorf("Search slug '%s': no API key available to serve the request", proxyConfig.Slug)
	c.JSON(http.StatusTooManyRequests, gin.H{"detail": "All search API keys are exhausted, please try again later"})
	return nil
}

func (h *SearchProxyHandler) doRequest(client *http.Client, target *services.TargetRequest) (*http.Response, error) {
	targetURL, err := url.Parse(target.URL)
	if err != nil {
		return nil, fmt.Errorf("invalid target URL: %w", err)
	}

	if len(target.Params) > 0 {
		query := targetURL.Query()
		for key, value := range target.Params {
			query.Set(key, value)
		}
		targetURL.RawQuery = query.Encode()
	}

	req, err := http.NewRequest(target.Method, targetURL.String(), bytes.NewReader(target.Body))
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}
	for key, value := range target.Headers {
		req.Header.Set(key, value)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to send request: %w", err)
	}

	timeoutSeconds := 0
	if h.cfg != nil {
		timeoutSeconds = h.cfg.ProxyTimeout
	}
	wrapUpstreamBody(resp, timeoutSeconds)

	logger.Infof("Search slug '%s': received response from target with status code: %d", target.URL, resp.StatusCode)
	return resp, nil
}

func (h *SearchProxyHandler) writeResponse(c *gin.Context, resp *http.Response) error {
	defer resp.Body.Close()

	for key, value := range utils.FilterResponseHeaders(resp.Header) {
		c.Header(key, value)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("failed to read response body: %w", err)
	}
	c.Data(resp.StatusCode, resp.Header.Get("Content-Type"), body)
	return nil
}
