package handlers

import (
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

// TestGenericProxyElevenLabsPreset covers the provider preset end to end:
// any HTTP method/path is forwarded, xi-api-key is injected raw (never Bearer
// and never the client's value), a 402 insufficient_credits rotates to the
// next account, and the failed key is cooled down.
func TestGenericProxyElevenLabsPreset(t *testing.T) {
	gin.SetMode(gin.TestMode)

	type seenRequest struct {
		method string
		path   string
		key    string
		auth   string
	}
	var mu sync.Mutex
	var seen []seenRequest
	calls := 0

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls++
		call := calls
		seen = append(seen, seenRequest{
			method: r.Method,
			path:   r.URL.Path,
			key:    r.Header.Get("xi-api-key"),
			auth:   r.Header.Get("Authorization"),
		})
		mu.Unlock()

		// First attempt: the first account has no credits. The proxy must
		// rotate to the second key instead of returning 402.
		if call == 1 {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusPaymentRequired)
			_, _ = w.Write([]byte(`{"detail":{"type":"payment_required","code":"insufficient_credits"}}`))
			return
		}

		if strings.HasPrefix(r.URL.Path, "/v1/text-to-speech/") {
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write([]byte("fake-mp3"))
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	repo := newCredentialTestRepo(t)
	apiFormat := "elevenlabs"
	keyName := "xi-api-key"
	keyLocation := "header"
	cfgRow := &models.ProxyConfig{
		Name:           "ElevenLabs",
		Slug:           "elevenlabs",
		ConfigType:     "GENERIC",
		IsActive:       true,
		TargetURL:      stringPtr(upstream.URL),
		APIFormat:      &apiFormat,
		APIKeyName:     &keyName,
		APIKeyLocation: &keyLocation,
	}
	if err := repo.GetDB().Create(cfgRow).Error; err != nil {
		t.Fatalf("create config: %v", err)
	}
	for _, key := range []string{"eleven-key-a", "eleven-key-b"} {
		if err := repo.GetDB().Create(&models.APIKey{
			ProxyConfigID: cfgRow.ID,
			KeyValue:      key,
			IsActive:      true,
		}).Error; err != nil {
			t.Fatalf("create key: %v", err)
		}
	}

	cacheClient := memory.NewMemoryCache()
	cfg := &config.Config{
		GlobalProxyKeys:                    "proxy-secret",
		ProxyTimeout:                       5,
		KeyCooldownSeconds:                 config.DefaultKeyCooldownSeconds,
		CreditsExhaustedCooldownSeconds:    config.DefaultCreditsExhaustedCooldownSeconds,
		CreditsExhaustedMaxCooldownSeconds: config.DefaultCreditsExhaustedMaxCooldownSeconds,
		UpstreamUserAgent:                  config.DefaultUpstreamUserAgent,
		WAFRetryUserAgent:                  config.DefaultWAFRetryUserAgent,
		UpstreamWAFRetry:                   true,
	}
	handler := NewProxyHandler(cfg, repo.GetDB(), cacheClient)
	router := gin.New()
	router.Any("/proxy/*slug", handler.HandleGenericProxy)

	// GET /v1/models: first key gets 402, second key succeeds.
	getReq := httptest.NewRequest(http.MethodGet, "/proxy/elevenlabs/v1/models", nil)
	getReq.Header.Set("X-Proxy-Key", "proxy-secret")
	// A client-supplied xi-api-key must be replaced, never forwarded.
	getReq.Header.Set("xi-api-key", "client-fake-key")
	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/models status = %d, want 200 (body: %s)", getRec.Code, getRec.Body.String())
	}

	// POST /v1/text-to-speech/<id>: any method is allowed for this preset,
	// and binary audio responses are passed back unchanged.
	postReq := httptest.NewRequest(http.MethodPost, "/proxy/elevenlabs/v1/text-to-speech/voice-1",
		strings.NewReader(`{"text":"hello","model_id":"eleven_v4"}`))
	postReq.Header.Set("X-Proxy-Key", "proxy-secret")
	postReq.Header.Set("Content-Type", "application/json")
	postRec := httptest.NewRecorder()
	router.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("POST TTS status = %d, want 200 (body: %s)", postRec.Code, postRec.Body.String())
	}
	if got := postRec.Header().Get("Content-Type"); !strings.Contains(got, "audio/mpeg") {
		t.Fatalf("TTS Content-Type = %q, want audio/mpeg", got)
	}
	if got := postRec.Body.String(); got != "fake-mp3" {
		t.Fatalf("TTS body = %q, want fake-mp3", got)
	}

	mu.Lock()
	got := append([]seenRequest(nil), seen...)
	mu.Unlock()
	if len(got) < 3 {
		t.Fatalf("upstream requests = %d, want at least 3", len(got))
	}

	// First two attempts are the same logical GET: both must carry a real
	// upstream key, no Authorization header, and must not repeat a key.
	if got[0].method != http.MethodGet || got[0].path != "/v1/models" {
		t.Fatalf("first upstream request = %s %s, want GET /v1/models", got[0].method, got[0].path)
	}
	if got[1].method != http.MethodGet || got[1].path != "/v1/models" {
		t.Fatalf("retry upstream request = %s %s, want GET /v1/models", got[1].method, got[1].path)
	}
	if got[0].key == "" || got[1].key == "" {
		t.Fatalf("missing xi-api-key on upstream requests: %+v", got[:2])
	}
	if got[0].key == got[1].key {
		t.Fatalf("402 retry reused the same key: %q", got[0].key)
	}
	if got[0].key == "client-fake-key" || got[1].key == "client-fake-key" {
		t.Fatalf("client-supplied xi-api-key was forwarded: %+v", got[:2])
	}
	for _, r := range got {
		if r.auth != "" {
			t.Fatalf("unexpected Authorization header upstream: %q", r.auth)
		}
	}

	last := got[len(got)-1]
	if last.method != http.MethodPost || last.path != "/v1/text-to-speech/voice-1" {
		t.Fatalf("last upstream request = %s %s, want POST /v1/text-to-speech/voice-1", last.method, last.path)
	}

	// The 402 key must be cooling down so the next request prefers another
	// account before hitting the exhausted one again.
	rotator := services.NewKeyRotator(cfg, cacheClient, "Test ElevenLabs")
	if remaining := rotator.RemainingCooldown(cfgRow.ID, got[0].key); remaining <= 0 {
		t.Fatalf("402 key %q was not cooled down", got[0].key)
	}
}
