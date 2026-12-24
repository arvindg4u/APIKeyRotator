package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"api-key-rotator/backend/internal/config"
	"api-key-rotator/backend/internal/infrastructure/cache/memory"
	"api-key-rotator/backend/internal/models"

	"github.com/gin-gonic/gin"
)

func TestExportAPIKeysRequiresPasswordAndMasksOtherResponses(t *testing.T) {
	gin.SetMode(gin.TestMode)
	repo := newCredentialTestRepo(t)
	cfgRow := &models.ProxyConfig{Name: "export-svc", Slug: "export-svc", ConfigType: "LLM", IsActive: true}
	if err := repo.GetDB().Create(cfgRow).Error; err != nil {
		t.Fatalf("create config: %v", err)
	}
	for _, key := range []string{"sk-secret-active-key", "sk-secret-disabled-key"} {
		if err := repo.GetDB().Create(&models.APIKey{
			ProxyConfigID: cfgRow.ID,
			KeyValue:      key,
			IsActive:      true,
		}).Error; err != nil {
			t.Fatalf("create key: %v", err)
		}
	}
	if err := repo.GetDB().Model(&models.APIKey{}).Where("key_value = ?", "sk-secret-disabled-key").Update("is_active", false).Error; err != nil {
		t.Fatalf("disable key: %v", err)
	}

	cfg := &config.Config{AdminUsername: "admin", AdminPassword: "correct-password"}
	handler := NewManagementHandler(cfg, repo, memory.NewMemoryCache())
	router := gin.New()
	router.GET("/keys/:id", handler.GetKeysForConfig)
	router.POST("/keys/:id/export", handler.ExportAPIKeys)

	// The normal admin listing never leaks full keys.
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/keys/"+strconv.Itoa(int(cfgRow.ID)), nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d", rec.Code)
	}
	if bytes.Contains(rec.Body.Bytes(), []byte("sk-secret-active-key")) {
		t.Fatalf("listing leaked plaintext key: %s", rec.Body.String())
	}

	// Wrong password is rejected.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/keys/"+strconv.Itoa(int(cfgRow.ID))+"/export", bytes.NewBufferString(`{"password":"wrong"}`)))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("wrong password status = %d, want 403", rec.Code)
	}

	// Correct password returns only active plaintext keys with no-store headers.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/keys/"+strconv.Itoa(int(cfgRow.ID))+"/export", bytes.NewBufferString(`{"password":"correct-password"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("export status = %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Count int      `json:"count"`
		Keys  []string `json:"keys"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Count != 1 || len(resp.Keys) != 1 || resp.Keys[0] != "sk-secret-active-key" {
		t.Fatalf("unexpected export response: %+v", resp)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q", rec.Header().Get("Cache-Control"))
	}
}
