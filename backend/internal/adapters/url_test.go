package adapters

import "testing"

func TestJoinUpstreamURL(t *testing.T) {
	tests := []struct {
		name   string
		base   string
		action string
		want   string
	}{
		{
			name:   "openai base without version",
			base:   "https://openrouter.ai/api/v1",
			action: "chat/completions",
			want:   "https://openrouter.ai/api/v1/chat/completions",
		},
		{
			name:   "openai base plus sdk v1 is not doubled",
			base:   "https://api.openai.com/v1",
			action: "v1/chat/completions",
			want:   "https://api.openai.com/v1/chat/completions",
		},
		{
			name:   "anthropic unversioned base keeps action v1",
			base:   "https://api.anthropic.com",
			action: "v1/messages",
			want:   "https://api.anthropic.com/v1/messages",
		},
		{
			name:   "anthropic versioned base is not doubled",
			base:   "https://tokenharbor.ai/v1",
			action: "v1/messages",
			want:   "https://tokenharbor.ai/v1/messages",
		},
		{
			name:   "repeated version prefixes are all stripped",
			base:   "https://example.com/v1",
			action: "v1/v1/messages",
			want:   "https://example.com/v1/messages",
		},
		{
			name:   "bare version action collapses to base",
			base:   "https://api.openai.com/v1",
			action: "v1",
			want:   "https://api.openai.com/v1",
		},
		{
			name:   "gemini versioned base is not doubled",
			base:   "https://generativelanguage.googleapis.com/v1beta",
			action: "v1beta/models/gemini-2.5-flash:generateContent",
			want:   "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
		},
		{
			name:   "gemini unversioned base keeps action v1beta",
			base:   "https://generativelanguage.googleapis.com",
			action: "v1beta/models",
			want:   "https://generativelanguage.googleapis.com/v1beta/models",
		},
		{
			name:   "trailing and leading slashes are trimmed",
			base:   "https://example.com/v1/",
			action: "/v1/messages",
			want:   "https://example.com/v1/messages",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := joinUpstreamURL(tt.base, tt.action); got != tt.want {
				t.Errorf("joinUpstreamURL(%q, %q) = %q, want %q", tt.base, tt.action, got, tt.want)
			}
		})
	}
}
