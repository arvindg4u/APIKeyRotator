package handlers

import (
	"testing"
)

func strptr(s string) *string { return &s }

// modelsURLFor is a small helper so the tests read close to the old modelsURL.
func modelsURLFor(apiFormat, base string) (string, error) {
	return modelProviderFor(apiFormat).ModelsURL(base)
}

func TestModelsURLProviders(t *testing.T) {
	tests := []struct {
		name      string
		apiFormat string
		base      string
		want      string
		wantErr   bool
	}{
		{
			name:      "empty base is an error",
			apiFormat: "openai_compatible",
			base:      "",
			wantErr:   true,
		},
		{
			name:      "openai base already versioned",
			apiFormat: "openai_compatible",
			base:      "https://api.openai.com/v1/",
			want:      "https://api.openai.com/v1/models",
		},
		{
			name:      "openai base without version keeps host",
			apiFormat: "openai_compatible",
			base:      "https://openrouter.ai/api/v1",
			want:      "https://openrouter.ai/api/v1/models",
		},
		{
			name:      "unknown format falls back to openai shape",
			apiFormat: "something_new",
			base:      "https://example.com/v1",
			want:      "https://example.com/v1/models",
		},
		{
			name:      "anthropic base without version gets /v1",
			apiFormat: "anthropic_native",
			base:      "https://api.anthropic.com",
			want:      "https://api.anthropic.com/v1/models",
		},
		{
			name:      "anthropic base already versioned is not doubled",
			apiFormat: "anthropic_native",
			base:      "https://api.anthropic.com/v1",
			want:      "https://api.anthropic.com/v1/models",
		},
		{
			name:      "gemini base gets /v1beta",
			apiFormat: "gemini_native",
			base:      "https://generativelanguage.googleapis.com",
			want:      "https://generativelanguage.googleapis.com/v1beta/models",
		},
		{
			name:      "gemini base already versioned is not doubled",
			apiFormat: "gemini_native",
			base:      "https://generativelanguage.googleapis.com/v1beta",
			want:      "https://generativelanguage.googleapis.com/v1beta/models",
		},
		{
			name:      "base pointing straight at the models endpoint is kept",
			apiFormat: "openai_compatible",
			base:      "https://example.com/v1/models",
			want:      "https://example.com/v1/models",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := modelsURLFor(tt.apiFormat, tt.base)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ModelsURL() error = nil, want error")
				}
				return
			}
			if err != nil {
				t.Fatalf("ModelsURL() error = %v", err)
			}
			if got != tt.want {
				t.Errorf("ModelsURL() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestParseModelsResponseProviders(t *testing.T) {
	tests := []struct {
		name       string
		apiFormat  string
		body       string
		wantID     string
		wantName   string
		wantCtx    int64
		wantHasCtx bool
	}{
		{
			name:      "openai without context window",
			apiFormat: "openai_compatible",
			body:      `{"object":"list","data":[{"id":"gpt-4o","object":"model","owned_by":"openai"}]}`,
			wantID:    "gpt-4o",
			wantName:  "gpt-4o",
		},
		{
			name:       "openrouter style context_length",
			apiFormat:  "openai_compatible",
			body:       `{"data":[{"id":"anthropic/claude-3.5-sonnet","context_length":200000}]}`,
			wantID:     "anthropic/claude-3.5-sonnet",
			wantName:   "anthropic/claude-3.5-sonnet",
			wantCtx:    200000,
			wantHasCtx: true,
		},
		{
			name:       "gemini native inputTokenLimit and display name",
			apiFormat:  "gemini_native",
			body:       `{"models":[{"name":"models/gemini-2.5-flash","displayName":"Gemini 2.5 Flash","inputTokenLimit":1048576,"outputTokenLimit":8192}],"nextPageToken":""}`,
			wantID:     "gemini-2.5-flash",
			wantName:   "Gemini 2.5 Flash",
			wantCtx:    1048576,
			wantHasCtx: true,
		},
		{
			name:       "anthropic native uses max_input_tokens as the window",
			apiFormat:  "anthropic_native",
			body:       `{"data":[{"type":"model","id":"claude-3-5-sonnet-20241022","display_name":"Claude 3.5 Sonnet","max_input_tokens":200000}],"has_more":false}`,
			wantID:     "claude-3-5-sonnet-20241022",
			wantName:   "Claude 3.5 Sonnet",
			wantCtx:    200000,
			wantHasCtx: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			page, err := modelProviderFor(tt.apiFormat).ParsePage([]byte(tt.body))
			if err != nil {
				t.Fatalf("ParsePage() error = %v", err)
			}
			if len(page.Models) != 1 {
				t.Fatalf("ParsePage() returned %d entries, want 1: %#v", len(page.Models), page.Models)
			}
			got := page.Models[0]
			if got.ID != tt.wantID {
				t.Errorf("ID = %q, want %q", got.ID, tt.wantID)
			}
			if got.Name != tt.wantName {
				t.Errorf("Name = %q, want %q", got.Name, tt.wantName)
			}
			if tt.wantHasCtx {
				if got.ContextWindow == nil || *got.ContextWindow != tt.wantCtx {
					t.Errorf("ContextWindow = %v, want %d", got.ContextWindow, tt.wantCtx)
				}
			} else if got.ContextWindow != nil {
				t.Errorf("ContextWindow = %v, want nil", *got.ContextWindow)
			}
		})
	}
}

func TestParsePagePagination(t *testing.T) {
	anthropic, err := modelProviderFor("anthropic_native").ParsePage(
		[]byte(`{"data":[{"id":"claude-a"}],"has_more":true,"last_id":"claude-a"}`))
	if err != nil {
		t.Fatalf("anthropic ParsePage() error = %v", err)
	}
	if anthropic.Next != "claude-a" {
		t.Errorf("anthropic Next = %q, want claude-a", anthropic.Next)
	}

	anthropicDone, err := modelProviderFor("anthropic_native").ParsePage(
		[]byte(`{"data":[{"id":"claude-a"}],"has_more":false,"last_id":"claude-a"}`))
	if err != nil {
		t.Fatalf("anthropic ParsePage() error = %v", err)
	}
	if anthropicDone.Next != "" {
		t.Errorf("anthropic Next = %q, want empty when has_more is false", anthropicDone.Next)
	}

	gemini, err := modelProviderFor("gemini_native").ParsePage(
		[]byte(`{"models":[{"name":"models/gemini-2.5-pro"}],"nextPageToken":"tok-2"}`))
	if err != nil {
		t.Fatalf("gemini ParsePage() error = %v", err)
	}
	if gemini.Next != "tok-2" {
		t.Errorf("gemini Next = %q, want tok-2", gemini.Next)
	}

	openai, err := modelProviderFor("openai_compatible").ParsePage([]byte(`{"data":[{"id":"gpt-4o"}]}`))
	if err != nil {
		t.Fatalf("openai ParsePage() error = %v", err)
	}
	if openai.Next != "" {
		t.Errorf("openai Next = %q, want empty (no cursor pagination)", openai.Next)
	}
}

func TestModelProviderCursorParams(t *testing.T) {
	cases := map[string]struct {
		cursor string
		params map[string]string
	}{
		"openai_compatible": {cursor: "", params: map[string]string{}},
		"anthropic_native":  {cursor: "after_id", params: map[string]string{"limit": "1000"}},
		"gemini_native":     {cursor: "pageToken", params: map[string]string{"pageSize": "1000"}},
	}
	for apiFormat, want := range cases {
		p := modelProviderFor(apiFormat)
		if p.CursorParam() != want.cursor {
			t.Errorf("%s CursorParam() = %q, want %q", apiFormat, p.CursorParam(), want.cursor)
		}
		if len(p.DefaultParams()) != len(want.params) {
			t.Errorf("%s DefaultParams() = %v, want %v", apiFormat, p.DefaultParams(), want.params)
			continue
		}
		for k, v := range want.params {
			if p.DefaultParams()[k] != v {
				t.Errorf("%s DefaultParams()[%q] = %q, want %q", apiFormat, k, p.DefaultParams()[k], v)
			}
		}
	}
}

func TestAnthropicProviderSetsVersionHeader(t *testing.T) {
	headers := modelProviderFor("anthropic_native").Headers()
	if headers["anthropic-version"] == "" {
		t.Fatalf("anthropic Headers() = %v, want an anthropic-version header", headers)
	}
	if len(modelProviderFor("openai_compatible").Headers()) != 0 {
		t.Errorf("openai Headers() should be empty, got %v", modelProviderFor("openai_compatible").Headers())
	}
}

func TestParseModelsResponseEmptyList(t *testing.T) {
	page, err := modelProviderFor("openai_compatible").ParsePage([]byte(`{"data":[]}`))
	if err != nil {
		t.Fatalf("ParsePage() error = %v", err)
	}
	if len(page.Models) != 0 {
		t.Fatalf("ParsePage() = %#v, want empty", page.Models)
	}
}

func TestParseModelsResponseDeduplicates(t *testing.T) {
	page, err := modelProviderFor("openai_compatible").ParsePage([]byte(`{"data":[{"id":"a"},{"id":"a"},{"id":"b"}]}`))
	if err != nil {
		t.Fatalf("ParsePage() error = %v", err)
	}
	if len(page.Models) != 2 {
		t.Fatalf("ParsePage() returned %d entries, want 2", len(page.Models))
	}
}

func TestParseModelsResponseRejectsNonList(t *testing.T) {
	if _, err := modelProviderFor("openai_compatible").ParsePage([]byte(`{"error":{"message":"nope"}}`)); err == nil {
		t.Fatal("ParsePage() error = nil, want error for a non-list response")
	}
}
