package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"api-key-rotator/backend/internal/config"
	"api-key-rotator/backend/internal/egress"
	"api-key-rotator/backend/internal/infrastructure/cache"
	"api-key-rotator/backend/internal/logger"
	"api-key-rotator/backend/internal/models"
	"api-key-rotator/backend/internal/services"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// MCPHandler exposes the official Tavily MCP tools over the MCP Streamable
// HTTP transport (JSON-RPC 2.0 over POST, application/json responses).
//
// Tools: tavily_search, tavily_extract, tavily_crawl, tavily_map,
// tavily_research, tavily_feedback. Each tool call is proxied to Tavily's REST
// API with the config's rotated key pool, so credit exhaustion rotates accounts.
type MCPHandler struct {
	cfg         *config.Config
	db          *gorm.DB
	cacheClient cache.CacheInterface
	egress      *egress.Manager
}

// NewMCPHandler creates the MCP handler.
func NewMCPHandler(cfg *config.Config, db *gorm.DB, cacheClient cache.CacheInterface) *MCPHandler {
	return &MCPHandler{cfg: cfg, db: db, cacheClient: cacheClient, egress: egress.New(cfg)}
}

const mcpProtocolVersion = "2025-06-18"

const mcpInstructions = "Search the web with Tavily through a rotating key pool. " +
	"Use tavily_search first; read a promising page with tavily_extract; use " +
	"tavily_map or tavily_crawl for site structure; tavily_research for deep " +
	"multi-source research. Quote sources from results rather than memory."

type jsonRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type jsonRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// HandleMCP serves /mcp/:slug. POST carries JSON-RPC; GET returns 405 (no
// server-initiated stream needed for these request/response tools).
func (h *MCPHandler) HandleMCP(c *gin.Context) {
	if c.Request.Method == http.MethodOptions {
		c.Status(http.StatusNoContent)
		return
	}
	if c.Request.Method != http.MethodPost {
		c.Header("Allow", "POST, OPTIONS")
		c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "Method not allowed"})
		return
	}

	slug := strings.TrimPrefix(c.Param("slug"), "/")
	if !h.authorized(c) {
		c.JSON(http.StatusUnauthorized, gin.H{
			"jsonrpc": "2.0",
			"error":   jsonRPCError{Code: -32001, Message: "invalid or missing proxy key"},
			"id":      nil,
		})
		return
	}

	var req jsonRPCRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"jsonrpc": "2.0",
			"error":   jsonRPCError{Code: -32700, Message: "parse error"},
			"id":      nil,
		})
		return
	}

	// Notifications (no id) are acknowledged with 202 and no body.
	if len(req.ID) == 0 {
		if req.Method == "notifications/initialized" || strings.HasPrefix(req.Method, "notifications/") {
			c.Status(http.StatusAccepted)
			return
		}
		c.Status(http.StatusAccepted)
		return
	}

	var (
		result any
		rpcErr *jsonRPCError
	)

	switch req.Method {
	case "initialize":
		result = map[string]any{
			"protocolVersion": mcpProtocolVersion,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "api-key-rotator-tavily", "version": "1.0.0"},
			"instructions":    mcpInstructions,
		}
	case "ping":
		result = map[string]any{}
	case "tools/list":
		result = map[string]any{"tools": tavilyMCPTools()}
	case "tools/call":
		result, rpcErr = h.handleToolCall(c, slug, req.Params)
	default:
		rpcErr = &jsonRPCError{Code: -32601, Message: fmt.Sprintf("method not found: %s", req.Method)}
	}

	resp := map[string]any{"jsonrpc": "2.0", "id": req.ID}
	if rpcErr != nil {
		resp["error"] = rpcErr
	} else {
		resp["result"] = result
	}
	c.JSON(http.StatusOK, resp)
}

func (h *MCPHandler) authorized(c *gin.Context) bool {
	key := ""
	if auth := c.GetHeader("Authorization"); auth != "" {
		if strings.HasPrefix(auth, "Bearer ") {
			key = strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
		} else {
			key = strings.TrimSpace(auth)
		}
	}
	if key == "" {
		key = strings.TrimSpace(c.GetHeader("X-Proxy-Key"))
	}
	if key == "" {
		return false
	}
	for _, valid := range h.cfg.GetGlobalProxyKeys() {
		if valid != "" && key == valid {
			return true
		}
	}
	return false
}

type toolCallParams struct {
	Name      string         `json:"name"`
	Arguments map[string]any `json:"arguments"`
}

func (h *MCPHandler) handleToolCall(c *gin.Context, slug string, rawParams json.RawMessage) (any, *jsonRPCError) {
	var params toolCallParams
	if err := json.Unmarshal(rawParams, &params); err != nil {
		return nil, &jsonRPCError{Code: -32602, Message: "invalid tool call params"}
	}

	config, err := h.loadSearchConfig(slug)
	if err != nil {
		return toolError(err.Error()), nil
	}
	provider := services.GetSearchProvider(derefString(config.APIFormat))

	args := params.Arguments
	if args == nil {
		args = map[string]any{}
	}
	body, err := json.Marshal(args)
	if err != nil {
		return toolError("invalid tool arguments"), nil
	}

	switch params.Name {
	case "tavily_search", "tavily_extract", "tavily_crawl", "tavily_map", "tavily_feedback":
		endpoint := map[string]string{
			"tavily_search":   "search",
			"tavily_extract":  "extract",
			"tavily_crawl":    "crawl",
			"tavily_map":      "map",
			"tavily_feedback": "feedback",
		}[params.Name]
		status, responseBody, _, err := h.callTavily(c.Request.Context(), config, provider, http.MethodPost, endpoint, body)
		if err != nil {
			return toolError(err.Error()), nil
		}
		if status < 200 || status >= 300 {
			return toolUpstreamError(status, responseBody), nil
		}
		return toolText(string(responseBody)), nil

	case "tavily_research":
		return h.handleResearch(c, config, provider, body)

	default:
		return nil, &jsonRPCError{Code: -32602, Message: fmt.Sprintf("unknown tool: %s", params.Name)}
	}
}

func (h *MCPHandler) handleResearch(c *gin.Context, config *models.ProxyConfig, provider services.SearchProvider, body []byte) (any, *jsonRPCError) {
	// Research is asynchronous: POST returns a request_id, then poll GET.
	// A research task is owned by the account that created it, so the same key
	// must serve every poll — rotating mid-task returns 404.
	status, responseBody, key, err := h.callTavily(c.Request.Context(), config, provider, http.MethodPost, "research", body)
	if err != nil {
		return toolError(err.Error()), nil
	}
	if status < 200 || status >= 300 {
		return toolUpstreamError(status, responseBody), nil
	}

	var created struct {
		RequestID string `json:"request_id"`
	}
	_ = json.Unmarshal(responseBody, &created)
	if created.RequestID == "" {
		return toolText(string(responseBody)), nil
	}

	deadline := time.Now().Add(10 * time.Minute)
	interval := 2 * time.Second
	for time.Now().Before(deadline) {
		select {
		case <-c.Request.Context().Done():
			return toolError("research cancelled"), nil
		case <-time.After(interval):
		}

		st, b, err := h.callTavilyWithKey(c.Request.Context(), config, provider, key, http.MethodGet, "research/"+created.RequestID, nil)
		if err != nil {
			return toolError(err.Error()), nil
		}
		if st < 200 || st >= 300 {
			return toolUpstreamError(st, b), nil
		}
		var poll struct {
			Status  string `json:"status"`
			Content string `json:"content"`
		}
		_ = json.Unmarshal(b, &poll)
		switch poll.Status {
		case "completed":
			return toolText(poll.Content), nil
		case "failed":
			return toolError("research task failed"), nil
		}

		if interval < 10*time.Second {
			interval = interval * 3 / 2
		}
	}
	return toolError("research timed out"), nil
}

// callTavily runs one Tavily REST call through the key rotation.
func (h *MCPHandler) callTavily(ctx context.Context, config *models.ProxyConfig, provider services.SearchProvider, method, endpoint string, body []byte) (int, []byte, string, error) {
	base := tavilyRoot(config)
	target := base + "/" + strings.TrimPrefix(endpoint, "/")

	rotator := services.NewKeyRotator(h.cfg, h.cacheClient, fmt.Sprintf("MCP for '%s'", config.Slug))
	tried := make(map[string]bool)
	var lastStatus int
	var lastBody []byte
	var lastKey string

	for {
		selected, err := rotator.Next(config, tried)
		if err != nil {
			if errors.Is(err, services.ErrNoAvailableKey) && lastStatus != 0 {
				return lastStatus, lastBody, lastKey, nil
			}
			return 0, nil, "", err
		}
		tried[selected.KeyValue] = true

		headers := map[string]string{"Content-Type": "application/json", "Accept": "application/json"}
		provider.InjectKey(headers, selected.KeyValue)

		resp, err := h.doRequest(ctx, method, target, headers, body)
		if err != nil {
			logger.Warningf("MCP '%s': %s %s failed with key %s: %v", config.Slug, method, endpoint, maskForKeyLog(selected.KeyValue), err)
			continue
		}

		respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
		resp.Body.Close()
		if readErr != nil {
			continue
		}

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return resp.StatusCode, respBody, selected.KeyValue, nil
		}

		class := provider.Classify(resp.StatusCode, resp.Header, respBody)
		if !class.Retryable() {
			return resp.StatusCode, respBody, selected.KeyValue, nil
		}
		switch class.Class {
		case services.SearchErrorCreditsExhausted:
			rotator.MarkExhausted(config.ID, selected.KeyValue, 0)
		case services.SearchErrorTransient:
			rotator.MarkRateLimited(config.ID, selected.KeyValue, class.Wait)
		case services.SearchErrorBadKey:
			rotator.MarkRateLimited(config.ID, selected.KeyValue, 0)
		}
		lastStatus, lastBody, lastKey = resp.StatusCode, respBody, selected.KeyValue
		logger.Warningf("MCP '%s': upstream %d for key %s, trying next key", config.Slug, resp.StatusCode, maskForKeyLog(selected.KeyValue))
	}
}

// callTavilyWithKey performs one Tavily call with a specific key (no rotation).
// Used to keep every research poll on the account that created the task.
func (h *MCPHandler) callTavilyWithKey(ctx context.Context, config *models.ProxyConfig, provider services.SearchProvider, key, method, endpoint string, body []byte) (int, []byte, error) {
	target := tavilyRoot(config) + "/" + strings.TrimPrefix(endpoint, "/")
	headers := map[string]string{"Content-Type": "application/json", "Accept": "application/json"}
	provider.InjectKey(headers, key)

	resp, err := h.doRequest(ctx, method, target, headers, body)
	if err != nil {
		return 0, nil, err
	}
	respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	resp.Body.Close()
	if readErr != nil {
		return resp.StatusCode, nil, readErr
	}
	return resp.StatusCode, respBody, nil
}

func (h *MCPHandler) doRequest(ctx context.Context, method, target string, headers map[string]string, body []byte) (*http.Response, error) {
	u, err := url.Parse(target)
	if err != nil {
		return nil, fmt.Errorf("invalid target URL: %w", err)
	}

	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), reader)
	if err != nil {
		return nil, err
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}

	ep := h.egress.Pick(egress.AffinityKey("mcp", target))
	client := newUpstreamHTTPClient(h.cfg.ProxyTimeout, ep.ProxyURL())
	resp, err := client.Do(req)
	if err != nil {
		h.egress.Report(ep, egress.OutcomeNetworkError)
		return nil, err
	}
	h.egress.Report(ep, egressOutcome(resp.StatusCode))

	timeout := 0
	if h.cfg != nil {
		timeout = h.cfg.ProxyTimeout
	}
	wrapUpstreamBody(resp, timeout)
	return resp, nil
}

func (h *MCPHandler) loadSearchConfig(slug string) (*models.ProxyConfig, error) {
	var config models.ProxyConfig
	if err := h.db.Preload("APIKeys").
		Where("slug = ? AND is_active = ? AND config_type = ?", slug, true, "SEARCH").
		First(&config).Error; err != nil {
		return nil, fmt.Errorf("search service configuration with slug '%s' not found or inactive", slug)
	}
	if len(services.ActiveAPIKeys(&config)) == 0 {
		return nil, fmt.Errorf("no active API keys for search service '%s'", config.Slug)
	}
	return &config, nil
}

// tavilyRoot strips a configured full endpoint (e.g. .../search) so MCP tools
// can address every Tavily endpoint from a host base URL.
func tavilyRoot(config *models.ProxyConfig) string {
	base := "https://api.tavily.com"
	if config != nil && config.TargetBaseURL != nil && strings.TrimSpace(*config.TargetBaseURL) != "" {
		base = strings.TrimSpace(*config.TargetBaseURL)
	}
	base = strings.TrimRight(base, "/")
	lower := strings.ToLower(base)
	for _, endpoint := range []string{"/search", "/extract", "/crawl", "/map", "/research", "/feedback"} {
		if strings.HasSuffix(lower, endpoint) {
			base = strings.TrimRight(base[:len(base)-len(endpoint)], "/")
			break
		}
	}
	return base
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func maskForKeyLog(key string) string {
	if len(key) <= 8 {
		return "****"
	}
	return key[:5] + "*****" + key[len(key)-3:]
}

func toolText(text string) map[string]any {
	return map[string]any{"content": []map[string]any{{"type": "text", "text": text}}}
}

func toolError(message string) map[string]any {
	return map[string]any{"content": []map[string]any{{"type": "text", "text": message}}, "isError": true}
}

func toolUpstreamError(status int, body []byte) map[string]any {
	return toolError(fmt.Sprintf("Tavily API error (%d): %s", status, strings.TrimSpace(string(body))))
}

// --- tool definitions (official Tavily MCP names/schemas) ---

func tavilyMCPTools() []map[string]any {
	return []map[string]any{
		{
			"name":        "tavily_search",
			"description": "Search the web for current information on any topic. Returns snippets and source URLs. Use tavily_extract to read a page in full.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query":               map[string]any{"type": "string", "description": "Search query. Keep it short and specific."},
					"search_depth":        map[string]any{"type": "string", "enum": []string{"basic", "advanced", "fast", "ultra-fast"}, "default": "basic"},
					"topic":               map[string]any{"type": "string", "enum": []string{"general", "news", "finance"}, "default": "general"},
					"time_range":          map[string]any{"type": "string", "enum": []string{"day", "week", "month", "year"}},
					"max_results":         map[string]any{"type": "number", "minimum": 0, "maximum": 20, "default": 5},
					"include_answer":      map[string]any{"type": "boolean", "default": false},
					"include_raw_content": map[string]any{"type": "boolean", "default": false},
					"include_images":      map[string]any{"type": "boolean", "default": false},
					"include_domains":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"exclude_domains":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"country":             map[string]any{"type": "string"},
				},
				"required":             []string{"query"},
				"additionalProperties": true,
			},
		},
		{
			"name":        "tavily_extract",
			"description": "Extract content from URLs as markdown or text. Use it to read a page in full or confirm a fact from search results.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"urls":           map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "URLs to extract."},
					"extract_depth":  map[string]any{"type": "string", "enum": []string{"basic", "advanced"}, "default": "basic"},
					"include_images": map[string]any{"type": "boolean", "default": false},
					"format":         map[string]any{"type": "string", "enum": []string{"markdown", "text"}, "default": "markdown"},
					"query":          map[string]any{"type": "string"},
				},
				"required":             []string{"urls"},
				"additionalProperties": true,
			},
		},
		{
			"name":        "tavily_crawl",
			"description": "Crawl a website starting from a URL, extracting content with configurable depth and breadth.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"url":            map[string]any{"type": "string"},
					"max_depth":      map[string]any{"type": "integer", "minimum": 1, "default": 1},
					"max_breadth":    map[string]any{"type": "integer", "minimum": 1, "default": 20},
					"limit":          map[string]any{"type": "integer", "minimum": 1, "default": 50},
					"instructions":   map[string]any{"type": "string"},
					"select_paths":   map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"select_domains": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"allow_external": map[string]any{"type": "boolean", "default": true},
					"extract_depth":  map[string]any{"type": "string", "enum": []string{"basic", "advanced"}, "default": "basic"},
					"format":         map[string]any{"type": "string", "enum": []string{"markdown", "text"}, "default": "markdown"},
				},
				"required":             []string{"url"},
				"additionalProperties": true,
			},
		},
		{
			"name":        "tavily_map",
			"description": "Map a website's structure and return the URLs found from a base URL.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"url":            map[string]any{"type": "string"},
					"max_depth":      map[string]any{"type": "integer", "minimum": 1, "default": 1},
					"max_breadth":    map[string]any{"type": "integer", "minimum": 1, "default": 20},
					"limit":          map[string]any{"type": "integer", "minimum": 1, "default": 50},
					"instructions":   map[string]any{"type": "string"},
					"select_paths":   map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"select_domains": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"allow_external": map[string]any{"type": "boolean", "default": true},
				},
				"required":             []string{"url"},
				"additionalProperties": true,
			},
		},
		{
			"name":        "tavily_research",
			"description": "Perform comprehensive multi-source research on a topic or question. 'mini' for narrow tasks, 'pro' for broad research, 'auto' to choose. Uses significant credits.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"input": map[string]any{"type": "string", "description": "A comprehensive description of the research task."},
					"model": map[string]any{"type": "string", "enum": []string{"mini", "pro", "auto"}, "default": "auto"},
				},
				"required":             []string{"input"},
				"additionalProperties": true,
			},
		},
		{
			"name":        "tavily_feedback",
			"description": "Submit structured feedback on a search request or session (scores, used sources, comments).",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"session_id":         map[string]any{"type": "string"},
					"request_id":         map[string]any{"type": "string"},
					"agent_score":        map[string]any{"type": []string{"number", "string"}},
					"human_score":        map[string]any{"type": []string{"number", "string"}},
					"comment":            map[string]any{"type": "string"},
					"response_delivered": map[string]any{"type": "string"},
					"used_urls":          map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"used_ids":           map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"used_citations":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"urls_scores":        map[string]any{"type": "array", "items": map[string]any{"type": "object"}},
				},
				"additionalProperties": true,
			},
		},
	}
}
