package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"

	"api-key-rotator/backend/internal/config"
	"api-key-rotator/backend/internal/infrastructure/cache/memory"
	"api-key-rotator/backend/internal/models"

	"github.com/gin-gonic/gin"
)

// TestListConfigModelsFetchesFromUpstreamWithInjectedKey covers the happy path:
// the handler calls the provider's /models endpoint on the configured base URL
// and injects the pooled upstream key (Bearer for OpenAI-compatible).
func TestListConfigModelsFetchesFromUpstreamWithInjectedKey(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var mu sync.Mutex
	var seenPath, seenAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seenPath = r.URL.Path
		seenAuth = r.Header.Get("Authorization")
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"gpt-4o"},{"id":"o3-mini","context_length":200000}]}`))
	}))
	defer upstream.Close()

	repo := newCredentialTestRepo(t)
	proxyConfig := &models.ProxyConfig{
		Name:          "openai-prod",
		Slug:          "openai-prod",
		ConfigType:    "LLM",
		IsActive:      true,
		TargetBaseURL: strptr(upstream.URL + "/v1"),
		APIFormat:     strptr("openai_compatible"),
	}
	if err := repo.CreateProxyConfig(proxyConfig); err != nil {
		t.Fatalf("create proxy config: %v", err)
	}
	if err := repo.CreateAPIKey(&models.APIKey{KeyValue: "sk-upstream", IsActive: true, ProxyConfigID: proxyConfig.ID}); err != nil {
		t.Fatalf("create api key: %v", err)
	}

	handler := NewManagementHandler(testModelConfig(), repo, memory.NewMemoryCache())
	engine := gin.New()
	engine.GET("/admin/proxy-configs/:id/models", handler.ListConfigModels)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/proxy-configs/"+strconv.Itoa(int(proxyConfig.ID))+"/models", nil)
	engine.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	if seenPath != "/v1/models" {
		t.Errorf("upstream path = %q, want /v1/models", seenPath)
	}
	if seenAuth != "Bearer sk-upstream" {
		t.Errorf("upstream Authorization = %q, want %q", seenAuth, "Bearer sk-upstream")
	}

	var got []ModelInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d models, want 2", len(got))
	}
	if got[0].ID != "gpt-4o" || got[0].ContextWindow != nil {
		t.Errorf("first model = %#v, want gpt-4o with nil context window", got[0])
	}
	if got[1].ID != "o3-mini" || got[1].ContextWindow == nil || *got[1].ContextWindow != 200000 {
		t.Errorf("second model = %#v, want o3-mini with context window 200000", got[1])
	}
}

// TestListConfigModelsRotatesPastRejectedKey verifies the handler falls through
// to the next pooled key when the provider rejects the first one.
func TestListConfigModelsRotatesPastRejectedKey(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var mu sync.Mutex
	var seenAuth []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seenAuth = append(seenAuth, r.Header.Get("Authorization"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") == "Bearer bad-key" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"invalid key"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"gemini-flash"}]}`))
	}))
	defer upstream.Close()

	repo := newCredentialTestRepo(t)
	proxyConfig := &models.ProxyConfig{
		Name:          "rotating",
		Slug:          "rotating",
		ConfigType:    "LLM",
		IsActive:      true,
		TargetBaseURL: strptr(upstream.URL + "/v1beta"),
		APIFormat:     strptr("openai_compatible"),
	}
	if err := repo.CreateProxyConfig(proxyConfig); err != nil {
		t.Fatalf("create proxy config: %v", err)
	}
	for _, key := range []string{"bad-key", "good-key"} {
		if err := repo.CreateAPIKey(&models.APIKey{KeyValue: key, IsActive: true, ProxyConfigID: proxyConfig.ID}); err != nil {
			t.Fatalf("create api key: %v", err)
		}
	}

	handler := NewManagementHandler(testModelConfig(), repo, memory.NewMemoryCache())
	engine := gin.New()
	engine.GET("/admin/proxy-configs/:id/models", handler.ListConfigModels)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/proxy-configs/"+strconv.Itoa(int(proxyConfig.ID))+"/models", nil)
	engine.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}
	mu.Lock()
	attempts := append([]string(nil), seenAuth...)
	mu.Unlock()
	if len(attempts) != 2 {
		t.Fatalf("upstream attempts = %v, want 2", attempts)
	}
	if attempts[0] != "Bearer bad-key" || attempts[1] != "Bearer good-key" {
		t.Errorf("upstream attempts = %v, want [Bearer bad-key, Bearer good-key]", attempts)
	}
}

// TestListConfigModelsGeminiPaginates covers a non-OpenAI dialect end to end:
// the Gemini base URL has no version segment, the endpoint is paginated, and
// the key goes in the x-goog-api-key header.
func TestListConfigModelsGeminiPaginates(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var mu sync.Mutex
	var paths, keys, pageTokens, pageSizes []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		keys = append(keys, r.Header.Get("x-goog-api-key"))
		pageTokens = append(pageTokens, r.URL.Query().Get("pageToken"))
		pageSizes = append(pageSizes, r.URL.Query().Get("pageSize"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("pageToken") == "" {
			_, _ = w.Write([]byte(`{"models":[{"name":"models/gemini-2.5-flash","displayName":"Gemini 2.5 Flash","inputTokenLimit":1048576}],"nextPageToken":"p2"}`))
			return
		}
		_, _ = w.Write([]byte(`{"models":[{"name":"models/gemini-2.5-pro","displayName":"Gemini 2.5 Pro","inputTokenLimit":2097152}]}`))
	}))
	defer upstream.Close()

	repo := newCredentialTestRepo(t)
	proxyConfig := &models.ProxyConfig{
		Name:          "gem",
		Slug:          "gem",
		ConfigType:    "LLM",
		IsActive:      true,
		TargetBaseURL: strptr(upstream.URL), // no /v1beta on purpose
		APIFormat:     strptr("gemini_native"),
	}
	if err := repo.CreateProxyConfig(proxyConfig); err != nil {
		t.Fatalf("create proxy config: %v", err)
	}
	if err := repo.CreateAPIKey(&models.APIKey{KeyValue: "goog-key", IsActive: true, ProxyConfigID: proxyConfig.ID}); err != nil {
		t.Fatalf("create api key: %v", err)
	}

	handler := NewManagementHandler(testModelConfig(), repo, memory.NewMemoryCache())
	engine := gin.New()
	engine.GET("/admin/proxy-configs/:id/models", handler.ListConfigModels)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/proxy-configs/"+strconv.Itoa(int(proxyConfig.ID))+"/models", nil)
	engine.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}

	var got []ModelInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(got) != 2 || got[0].ID != "gemini-2.5-flash" || got[1].ID != "gemini-2.5-pro" {
		t.Fatalf("got %#v, want the two gemini models with the prefix stripped", got)
	}
	if got[0].ContextWindow == nil || *got[0].ContextWindow != 1048576 {
		t.Errorf("first context window = %v, want 1048576", got[0].ContextWindow)
	}

	mu.Lock()
	defer mu.Unlock()
	for _, p := range paths {
		if p != "/v1beta/models" {
			t.Errorf("upstream path = %q, want /v1beta/models", p)
		}
	}
	for _, k := range keys {
		if k != "goog-key" {
			t.Errorf("x-goog-api-key = %q, want goog-key", k)
		}
	}
	if len(pageTokens) != 2 || pageTokens[0] != "" || pageTokens[1] != "p2" {
		t.Errorf("pageToken sequence = %v, want [\"\" p2]", pageTokens)
	}
	for _, s := range pageSizes {
		if s != "1000" {
			t.Errorf("pageSize = %q, want 1000", s)
		}
	}
}

// TestListConfigModelsAnthropicUsesVersionHeaderAndCursor covers the Anthropic
// dialect: /v1 is derived from an unversioned base, the anthropic-version header
// is set, and has_more/last_id drive the after_id cursor.
func TestListConfigModelsAnthropicUsesVersionHeaderAndCursor(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var mu sync.Mutex
	var paths, versions, authHeaders, afterIDs, limits []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		versions = append(versions, r.Header.Get("anthropic-version"))
		authHeaders = append(authHeaders, r.Header.Get("Authorization"))
		afterIDs = append(afterIDs, r.URL.Query().Get("after_id"))
		limits = append(limits, r.URL.Query().Get("limit"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("after_id") == "" {
			_, _ = w.Write([]byte(`{"data":[{"type":"model","id":"claude-a","display_name":"Claude A","max_input_tokens":200000}],"has_more":true,"last_id":"claude-a"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"type":"model","id":"claude-b","display_name":"Claude B","max_input_tokens":500000}],"has_more":false,"last_id":"claude-b"}`))
	}))
	defer upstream.Close()

	repo := newCredentialTestRepo(t)
	proxyConfig := &models.ProxyConfig{
		Name:          "claude",
		Slug:          "claude",
		ConfigType:    "LLM",
		IsActive:      true,
		TargetBaseURL: strptr(upstream.URL), // no /v1 on purpose
		APIFormat:     strptr("anthropic_native"),
	}
	if err := repo.CreateProxyConfig(proxyConfig); err != nil {
		t.Fatalf("create proxy config: %v", err)
	}
	if err := repo.CreateAPIKey(&models.APIKey{KeyValue: "sk-ant", IsActive: true, ProxyConfigID: proxyConfig.ID}); err != nil {
		t.Fatalf("create api key: %v", err)
	}

	handler := NewManagementHandler(testModelConfig(), repo, memory.NewMemoryCache())
	engine := gin.New()
	engine.GET("/admin/proxy-configs/:id/models", handler.ListConfigModels)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/proxy-configs/"+strconv.Itoa(int(proxyConfig.ID))+"/models", nil)
	engine.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body = %s", rec.Code, rec.Body.String())
	}

	var got []ModelInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(got) != 2 || got[0].ID != "claude-a" || got[1].ID != "claude-b" {
		t.Fatalf("got %#v, want claude-a and claude-b", got)
	}
	if got[1].ContextWindow == nil || *got[1].ContextWindow != 500000 {
		t.Errorf("second context window = %v, want 500000", got[1].ContextWindow)
	}

	mu.Lock()
	defer mu.Unlock()
	for _, p := range paths {
		if p != "/v1/models" {
			t.Errorf("upstream path = %q, want /v1/models", p)
		}
	}
	for _, v := range versions {
		if v == "" {
			t.Errorf("anthropic-version header missing")
		}
	}
	for _, k := range authHeaders {
		if k != "Bearer sk-ant" {
			t.Errorf("Authorization = %q, want %q", k, "Bearer sk-ant")
		}
	}
	for _, l := range limits {
		if l != "1000" {
			t.Errorf("limit = %q, want 1000", l)
		}
	}
	if len(afterIDs) != 2 || afterIDs[0] != "" || afterIDs[1] != "claude-a" {
		t.Errorf("after_id sequence = %v, want [\"\" claude-a]", afterIDs)
	}
}

func testModelConfig() *config.Config {
	return &config.Config{
		ProxyTimeout:       5,
		KeyCooldownSeconds: config.DefaultKeyCooldownSeconds,
		UpstreamUserAgent:  config.DefaultUpstreamUserAgent,
	}
}
