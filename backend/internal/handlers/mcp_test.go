package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"api-key-rotator/backend/internal/infrastructure/cache/memory"
	"api-key-rotator/backend/internal/models"
	"api-key-rotator/backend/internal/services"

	"github.com/gin-gonic/gin"
)

func newMCPTestHandler(t *testing.T, upstreamURL string, keys ...string) (*MCPHandler, int32, *memory.Cache) {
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
		if err := repo.GetDB().Create(&models.APIKey{ProxyConfigID: cfgRow.ID, KeyValue: key, IsActive: true}).Error; err != nil {
			t.Fatalf("create key: %v", err)
		}
	}
	cacheClient := memory.NewMemoryCache()
	return NewMCPHandler(newSearchTestConfig(), repo.GetDB(), cacheClient), cfgRow.ID, cacheClient
}

func mcpRouter(h *MCPHandler) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Any("/mcp/:slug", h.HandleMCP)
	return r
}

func mcpCall(t *testing.T, router *gin.Engine, body string) map[string]any {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/mcp/tavily", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer proxy-secret")
	req.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	var out map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &out); err != nil {
		t.Fatalf("invalid JSON response: %v (%s)", err, recorder.Body.String())
	}
	return out
}

func TestMCPInitializeAndToolsList(t *testing.T) {
	handler, _, _ := newMCPTestHandler(t, "https://example.invalid", "mcp-1")
	router := mcpRouter(handler)

	init := mcpCall(t, router, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)
	result, _ := init["result"].(map[string]any)
	if result == nil {
		t.Fatalf("initialize result missing: %v", init)
	}
	if result["protocolVersion"] != "2025-06-18" {
		t.Fatalf("protocolVersion = %v", result["protocolVersion"])
	}

	list := mcpCall(t, router, `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`)
	listResult, _ := list["result"].(map[string]any)
	tools, _ := listResult["tools"].([]any)
	if len(tools) != 6 {
		t.Fatalf("tools = %d, want 6", len(tools))
	}
	names := map[string]bool{}
	for _, tool := range tools {
		if m, ok := tool.(map[string]any); ok {
			names[m["name"].(string)] = true
		}
	}
	for _, want := range []string{"tavily_search", "tavily_extract", "tavily_crawl", "tavily_map", "tavily_research", "tavily_feedback"} {
		if !names[want] {
			t.Fatalf("missing tool %s (have %v)", want, names)
		}
	}
}

func TestMCPToolCallSearch(t *testing.T) {
	var gotAuth, gotPath string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"query":"hi","results":[{"title":"t","url":"https://e.com"}]}`))
	}))
	defer upstream.Close()

	handler, _, _ := newMCPTestHandler(t, upstream.URL, "mcpsearch-1")
	router := mcpRouter(handler)

	resp := mcpCall(t, router, `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"tavily_search","arguments":{"query":"hi"}}}`)
	result, _ := resp["result"].(map[string]any)
	if result == nil {
		t.Fatalf("result missing: %v", resp)
	}
	content, _ := result["content"].([]any)
	if len(content) == 0 {
		t.Fatalf("content missing: %v", result)
	}
	first, _ := content[0].(map[string]any)
	text, _ := first["text"].(string)
	if !strings.Contains(text, `"results"`) {
		t.Fatalf("unexpected tool text: %s", text)
	}
	if gotAuth != "Bearer mcpsearch-1" {
		t.Fatalf("upstream Authorization = %q", gotAuth)
	}
	if gotPath != "/search" {
		t.Fatalf("upstream path = %q, want /search", gotPath)
	}
}

func TestMCPToolCallRotatesOnCreditsExhausted(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") == "Bearer mcp-rot-1" {
			w.WriteHeader(432)
			_, _ = w.Write([]byte(`{"detail":{"error":"plan usage limit exceeded"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"results":[{"title":"served by second key"}]}`))
	}))
	defer upstream.Close()

	handler, configID, cacheClient := newMCPTestHandler(t, upstream.URL, "mcp-rot-1", "mcp-rot-2")
	router := mcpRouter(handler)

	resp := mcpCall(t, router, `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"tavily_search","arguments":{"query":"hi"}}}`)
	result, _ := resp["result"].(map[string]any)
	content, _ := result["content"].([]any)
	first, _ := content[0].(map[string]any)
	if !strings.Contains(first["text"].(string), "served by second key") {
		t.Fatalf("expected the second key's result, got %v", first["text"])
	}

	rotator := services.NewKeyRotator(newSearchTestConfig(), cacheClient, "test")
	if rotator.RemainingCooldown(configID, "mcp-rot-1") <= 0 {
		t.Fatal("first key should be cooled after 432")
	}
}

func TestMCPRejectsBadProxyKey(t *testing.T) {
	handler, _, _ := newMCPTestHandler(t, "https://example.invalid", "mcp-1")
	router := mcpRouter(handler)

	req := httptest.NewRequest(http.MethodPost, "/mcp/tavily", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Authorization", "Bearer wrong")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", recorder.Code)
	}
}

func TestMCPUnknownTool(t *testing.T) {
	handler, _, _ := newMCPTestHandler(t, "https://example.invalid", "mcp-1")
	router := mcpRouter(handler)

	resp := mcpCall(t, router, `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"nope","arguments":{}}}`)
	if _, ok := resp["error"]; !ok {
		t.Fatalf("expected a JSON-RPC error, got %v", resp)
	}
}

// Research tasks belong to the account that created them: every poll must use
// the same key, otherwise Tavily answers 404 "No research task found".
func TestMCPResearchPinsCreatingKey(t *testing.T) {
	var mu sync.Mutex
	var auths []string

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		auths = append(auths, r.Header.Get("Authorization"))
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/research":
			w.WriteHeader(http.StatusCreated)
			_, _ = fmt.Fprint(w, `{"request_id":"req-1","status":"pending"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/research/req-1":
			if r.Header.Get("Authorization") != "Bearer research-1" {
				w.WriteHeader(http.StatusNotFound)
				_, _ = fmt.Fprint(w, `{"detail":"No research task found for this request ID"}`)
				return
			}
			_, _ = fmt.Fprint(w, `{"status":"completed","content":"research done"}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	handler, _, _ := newMCPTestHandler(t, upstream.URL, "research-1", "research-2")
	router := mcpRouter(handler)

	resp := mcpCall(t, router, `{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"tavily_research","arguments":{"input":"why is the sky blue","model":"mini"}}}`)
	result, _ := resp["result"].(map[string]any)
	if result == nil {
		t.Fatalf("result missing: %v", resp)
	}
	content, _ := result["content"].([]any)
	first, _ := content[0].(map[string]any)
	if got := first["text"].(string); got != "research done" {
		t.Fatalf("research text = %q, want %q (all calls must use the creating key)", got, "research done")
	}

	mu.Lock()
	defer mu.Unlock()
	for _, auth := range auths {
		if auth != "Bearer research-1" {
			t.Fatalf("research used %q; must pin the creating key for every poll (all: %v)", auth, auths)
		}
	}
}
