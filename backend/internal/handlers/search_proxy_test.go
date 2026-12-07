package handlers

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"api-key-rotator/backend/internal/config"
	"api-key-rotator/backend/internal/infrastructure/cache/memory"
	"api-key-rotator/backend/internal/models"
	"api-key-rotator/backend/internal/services"

	"github.com/gin-gonic/gin"
)

func newSearchTestConfig() *config.Config {
	return &config.Config{
		GlobalProxyKeys:                   "proxy-secret",
		ProxyTimeout:                      5,
		KeyCooldownSeconds:                config.DefaultKeyCooldownSeconds,
		KeyMaxCooldownSeconds:             config.DefaultMaxKeyCooldownSeconds,
		FreeTierCooldownSeconds:           config.DefaultFreeTierCooldownSeconds,
		FreeTierMaxCooldownSeconds:        config.DefaultFreeTierMaxCooldownSeconds,
		SearchExhaustedCooldownSeconds:    config.DefaultSearchExhaustedCooldownSeconds,
		SearchExhaustedMaxCooldownSeconds: config.DefaultSearchExhaustedMaxCooldownSeconds,
		UpstreamUserAgent:                 config.DefaultUpstreamUserAgent,
		WAFRetryUserAgent:                 config.DefaultWAFRetryUserAgent,
	}
}

func newSearchTestHandler(t *testing.T, upstreamURL string, keys ...string) (*SearchProxyHandler, int32, *memory.Cache) {
	t.Helper()
	repo := newCredentialTestRepo(t)

	cfgRow := &models.ProxyConfig{
		Name:          "tavily",
		Slug:          "tavily",
		ConfigType:    "SEARCH",
		IsActive:      true,
		TargetBaseURL: stringPtr(upstreamURL),
		APIFormat:     stringPtr("tavily"),
	}
	if err := repo.GetDB().Create(cfgRow).Error; err != nil {
		t.Fatalf("create config: %v", err)
	}
	for _, key := range keys {
		if err := repo.GetDB().Create(&models.APIKey{
			ProxyConfigID: cfgRow.ID,
			KeyValue:      key,
			IsActive:      true,
		}).Error; err != nil {
			t.Fatalf("create key: %v", err)
		}
	}

	cacheClient := memory.NewMemoryCache()
	return NewSearchProxyHandler(newSearchTestConfig(), repo.GetDB(), cacheClient), cfgRow.ID, cacheClient
}

func searchRouter(h *SearchProxyHandler) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Any("/search/:slug/*action", h.HandleSearchProxy)
	return router
}

func doSearchCall(router *gin.Engine, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/search/tavily/search", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer proxy-secret")
	req.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	return recorder
}

func TestSearchProxyInjectsBearerAndPassesBody(t *testing.T) {
	var gotAuth, gotBody string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[{"title":"ok"}]}`))
	}))
	defer upstream.Close()

	handler, _, _ := newSearchTestHandler(t, upstream.URL, "inj-1", "inj-2")
	recorder := doSearchCall(searchRouter(handler), `{"query":"hello"}`)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body: %s)", recorder.Code, recorder.Body.String())
	}
	if gotAuth != "Bearer inj-1" {
		t.Fatalf("upstream Authorization = %q, want %q", gotAuth, "Bearer inj-1")
	}
	if gotBody != `{"query":"hello"}` {
		t.Fatalf("upstream body = %q", gotBody)
	}
	if strings.Contains(recorder.Body.String(), "proxy-secret") {
		t.Fatal("proxy key leaked into the response")
	}
}

func TestSearchProxyRotatesOnCreditsExhausted(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Header.Get("Authorization"))
		mu.Unlock()
		if r.Header.Get("Authorization") == "Bearer rot-1" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(432)
			_, _ = w.Write([]byte(`{"detail":{"error":"This request exceeds your plan's set usage limit."}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[{"title":"served by rot-2"}]}`))
	}))
	defer upstream.Close()

	handler, configID, cacheClient := newSearchTestHandler(t, upstream.URL, "rot-1", "rot-2")
	recorder := doSearchCall(searchRouter(handler), `{"query":"hello"}`)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body: %s)", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "served by rot-2") {
		t.Fatalf("body = %s, want the second key's response", recorder.Body.String())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 || calls[0] != "Bearer rot-1" || calls[1] != "Bearer rot-2" {
		t.Fatalf("upstream calls = %v, want rot-1 then rot-2", calls)
	}

	rotator := services.NewKeyRotator(newSearchTestConfig(), cacheClient, "test")
	if remaining := rotator.RemainingCooldown(configID, "rot-1"); remaining <= 0 {
		t.Fatal("rot-1 should be cooled down after 432")
	}
	if remaining := rotator.RemainingCooldown(configID, "rot-2"); remaining != 0 {
		t.Fatalf("rot-2 remaining cooldown = %s, want 0", remaining)
	}
}

func TestSearchProxyRetriesRateLimit(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer rl-1" {
			w.Header().Set("Retry-After", "30")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"detail":{"error":"excessive requests"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[]}`))
	}))
	defer upstream.Close()

	handler, configID, cacheClient := newSearchTestHandler(t, upstream.URL, "rl-1", "rl-2")
	recorder := doSearchCall(searchRouter(handler), `{"query":"hello"}`)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	rotator := services.NewKeyRotator(newSearchTestConfig(), cacheClient, "test")
	if remaining := rotator.RemainingCooldown(configID, "rl-1"); remaining <= 0 {
		t.Fatal("rl-1 should be cooled after 429")
	}
}

func TestSearchProxyPassesThroughClientError(t *testing.T) {
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_, _ = w.Write([]byte(`{"detail":[{"msg":"invalid query"}]}`))
	}))
	defer upstream.Close()

	handler, _, _ := newSearchTestHandler(t, upstream.URL, "ce-1", "ce-2")
	recorder := doSearchCall(searchRouter(handler), `{"query":"hello"}`)

	if recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422", recorder.Code)
	}
	if calls != 1 {
		t.Fatalf("upstream calls = %d, want 1 (no rotation on a client error)", calls)
	}
}

func TestSearchProxyExhaustedReplaysLastResponse(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(432)
		_, _ = w.Write([]byte(`{"detail":{"error":"plan usage limit exceeded"}}`))
	}))
	defer upstream.Close()

	handler, _, _ := newSearchTestHandler(t, upstream.URL, "ex-1", "ex-2")
	recorder := doSearchCall(searchRouter(handler), `{"query":"hello"}`)

	if recorder.Code != 432 {
		t.Fatalf("status = %d, want 432", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "plan usage limit") {
		t.Fatalf("body = %s, want the upstream error", recorder.Body.String())
	}
	if recorder.Header().Get("Retry-After") == "" {
		t.Fatal("expected a Retry-After header when all keys are exhausted")
	}
}

func TestSearchProxyRejectsBadProxyKey(t *testing.T) {
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	handler, _, _ := newSearchTestHandler(t, upstream.URL, "rpk-1")
	router := searchRouter(handler)

	req := httptest.NewRequest(http.MethodPost, "/search/tavily/search", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer wrong-key")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
	if calls != 0 {
		t.Fatalf("upstream calls = %d, want 0", calls)
	}
}

func TestSearchProxyNonSearchConfigIsRejected(t *testing.T) {
	repo := newCredentialTestRepo(t)
	cfgRow := &models.ProxyConfig{
		Name:          "llm-svc",
		Slug:          "tavily",
		ConfigType:    "LLM",
		IsActive:      true,
		TargetBaseURL: stringPtr("https://example.invalid"),
		APIFormat:     stringPtr("openai_compatible"),
	}
	if err := repo.GetDB().Create(cfgRow).Error; err != nil {
		t.Fatalf("create config: %v", err)
	}
	handler := NewSearchProxyHandler(newSearchTestConfig(), repo.GetDB(), memory.NewMemoryCache())

	recorder := doSearchCall(searchRouter(handler), `{}`)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", recorder.Code)
	}
}

// The handler must not forward the client's proxy key even when it is also
// present in the header set.
func TestSearchProxyStripsProxyKey(t *testing.T) {
	var seen string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()

	handler, _, _ := newSearchTestHandler(t, upstream.URL, "st-1")
	recorder := doSearchCall(searchRouter(handler), `{}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d", recorder.Code)
	}
	var payload map[string]any
	_ = json.Unmarshal(recorder.Body.Bytes(), &payload)
	if strings.Contains(seen, "proxy-secret") {
		t.Fatalf("proxy key was forwarded upstream: %q", seen)
	}
}

// A config may point at the full endpoint; the action must not be appended twice.
func TestSearchProxyDoesNotDuplicateEndpoint(t *testing.T) {
	var gotPath string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[]}`))
	}))
	defer upstream.Close()

	handler, _, _ := newSearchTestHandler(t, upstream.URL+"/search", "dup-1")
	recorder := doSearchCall(searchRouter(handler), `{"query":"hi"}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body: %s)", recorder.Code, recorder.Body.String())
	}
	if gotPath != "/search" {
		t.Fatalf("upstream path = %q, want /search (no duplication)", gotPath)
	}
}
