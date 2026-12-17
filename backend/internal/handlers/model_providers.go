package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// modelPage is one page of an upstream model catalogue plus the cursor for the
// next page (empty when there is none). Different providers paginate
// differently, so the provider owns that decision.
type modelPage struct {
	Models []ModelInfo
	Next   string
}

// modelProvider describes how to list models for one upstream dialect: where
// the endpoint lives, what static headers it needs, how it paginates, and how
// to normalize a page into ModelInfo. Adding a provider (e.g. Cohere, Mistral)
// means adding one entry to modelProviders; the handler never changes.
//
// The package keeps this interface private because model listing is only used
// by the admin handler in this package.
type modelProvider interface {
	// Name is the api_format this provider handles (for logs/tests).
	Name() string
	// ModelsURL resolves the absolute models endpoint from a configured base URL.
	ModelsURL(base string) (string, error)
	// Headers are headers required regardless of the key (e.g. anthropic-version).
	Headers() map[string]string
	// DefaultParams are query params applied to every request (e.g. a big page size).
	DefaultParams() map[string]string
	// CursorParam is the query parameter used for cursor pagination ("" = none).
	CursorParam() string
	// ParsePage normalizes one page of the response.
	ParsePage(body []byte) (modelPage, error)
}

// modelProviderFor resolves a provider from a config's api_format. Unknown or
// empty values fall back to the OpenAI-compatible shape, which covers the vast
// majority of gateways.
func modelProviderFor(apiFormat string) modelProvider {
	switch strings.ToLower(strings.TrimSpace(apiFormat)) {
	case "anthropic_native":
		return anthropicModelProvider{}
	case "gemini_native":
		return geminiModelProvider{}
	default:
		return openAIModelProvider{}
	}
}

// --- OpenAI-compatible (/v1/models) ---

type openAIModelProvider struct{}

func (openAIModelProvider) Name() string { return "openai_compatible" }

func (openAIModelProvider) ModelsURL(base string) (string, error) {
	return joinModelsURL(base, "models")
}

func (openAIModelProvider) Headers() map[string]string { return nil }

func (openAIModelProvider) DefaultParams() map[string]string { return nil }

func (openAIModelProvider) CursorParam() string { return "" }

func (openAIModelProvider) ParsePage(body []byte) (modelPage, error) {
	return parseGenericModelPage(body, "")
}

// --- Anthropic (/v1/models) ---

type anthropicModelProvider struct{}

func (anthropicModelProvider) Name() string { return "anthropic_native" }

func (anthropicModelProvider) ModelsURL(base string) (string, error) {
	return joinModelsURL(base, "v1/models")
}

func (anthropicModelProvider) Headers() map[string]string {
	// The version is independent of the key; a stable, widely accepted value.
	return map[string]string{"anthropic-version": "2023-06-01"}
}

func (anthropicModelProvider) DefaultParams() map[string]string {
	// Pull a large page so a single request usually returns the whole catalogue.
	return map[string]string{"limit": "1000"}
}

func (anthropicModelProvider) CursorParam() string { return "after_id" }

func (anthropicModelProvider) ParsePage(body []byte) (modelPage, error) {
	page, err := parseGenericModelPage(body, "")
	if err != nil {
		return modelPage{}, err
	}
	// {"data":[...],"has_more":true,"last_id":"..."} -> next page uses after_id.
	var meta struct {
		HasMore bool   `json:"has_more"`
		LastID  string `json:"last_id"`
	}
	_ = json.Unmarshal(bytes.TrimSpace(body), &meta)
	if meta.HasMore && meta.LastID != "" {
		page.Next = meta.LastID
	}
	return page, nil
}

// --- Gemini (/v1beta/models) ---

type geminiModelProvider struct{}

func (geminiModelProvider) Name() string { return "gemini_native" }

func (geminiModelProvider) ModelsURL(base string) (string, error) {
	return joinModelsURL(base, "v1beta/models")
}

func (geminiModelProvider) Headers() map[string]string { return nil }

func (geminiModelProvider) DefaultParams() map[string]string {
	return map[string]string{"pageSize": "1000"}
}

func (geminiModelProvider) CursorParam() string { return "pageToken" }

func (geminiModelProvider) ParsePage(body []byte) (modelPage, error) {
	// Gemini names are "models/<id>"; callers use the bare id.
	page, err := parseGenericModelPage(body, "models/")
	if err != nil {
		return modelPage{}, err
	}
	var meta struct {
		NextPageToken string `json:"nextPageToken"`
	}
	_ = json.Unmarshal(bytes.TrimSpace(body), &meta)
	page.Next = meta.NextPageToken
	return page, nil
}

// --- shared helpers ---

// joinModelsURL builds the models endpoint from a configured base URL.
//
// The configured base is whatever the client uses for inference, which may or
// may not already carry a version segment:
//
//	https://api.openai.com/v1        + "models"       -> .../v1/models
//	https://api.anthropic.com        + "v1/models"    -> .../v1/models
//	https://api.anthropic.com/v1     + "v1/models"    -> .../v1/models (not doubled)
//	https://generativelanguage...    + "v1beta/models"-> .../v1beta/models
//	https://example.com/v1/models    + anything       -> unchanged
func joinModelsURL(base, path string) (string, error) {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		return "", fmt.Errorf("target base URL is not configured")
	}
	lower := strings.ToLower(base)
	if strings.HasSuffix(lower, "/models") {
		return base, nil
	}
	// path is "models" or "<version>/models"; skip the version when the base
	// already ends with that same version segment.
	if i := strings.Index(path, "/"); i >= 0 {
		version, rest := path[:i], path[i+1:]
		if strings.HasSuffix(lower, "/"+strings.ToLower(version)) {
			return base + "/" + rest, nil
		}
	}
	return base + "/" + path, nil
}

// parseGenericModelPage reads the list out of a provider response and maps each
// entry to ModelInfo. stripPrefix removes a provider resource prefix (Gemini's
// "models/") from the id.
func parseGenericModelPage(body []byte, stripPrefix string) (modelPage, error) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return modelPage{}, fmt.Errorf("empty upstream response")
	}

	entries, err := extractModelEntries(trimmed)
	if err != nil {
		return modelPage{}, err
	}

	models := make([]ModelInfo, 0, len(entries))
	seen := make(map[string]bool)
	for _, entry := range entries {
		id := firstString(entry, "id", "model", "slug", "name")
		if id == "" {
			continue
		}
		if stripPrefix != "" {
			id = strings.TrimPrefix(id, stripPrefix)
		}
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true

		name := firstString(entry, "display_name", "displayName", "display")
		if name == "" {
			name = id
		}

		models = append(models, ModelInfo{
			ID:            id,
			Name:          name,
			ContextWindow: firstContextWindow(entry),
		})
	}

	return modelPage{Models: models}, nil
}

// extractModelEntries pulls the model array out of a response, accepting a
// top-level array or one wrapped in "data"/"models"/"result".
func extractModelEntries(trimmed []byte) ([]map[string]interface{}, error) {
	var entries []map[string]interface{}
	if err := json.Unmarshal(trimmed, &entries); err == nil {
		return entries, nil
	}

	var wrapper map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &wrapper); err != nil {
		return nil, err
	}

	for _, key := range []string{"data", "models", "result"} {
		raw, ok := wrapper[key]
		if !ok {
			continue
		}
		if err := json.Unmarshal(raw, &entries); err == nil {
			return entries, nil
		}
	}

	return nil, fmt.Errorf("upstream response does not contain a model list")
}

// firstString returns the first non-empty string among keys.
func firstString(entry map[string]interface{}, keys ...string) string {
	for _, key := range keys {
		value, ok := entry[key]
		if !ok {
			continue
		}
		if s, ok := value.(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// firstContextWindow extracts the context window (in tokens) from an entry.
// Providers use many different field names; nil means "upstream did not say".
func firstContextWindow(entry map[string]interface{}) *int64 {
	for _, key := range []string{
		"context_window", "context_length", "contextWindow", "contextLength",
		"max_context_length", "max_context_window", "max_input_tokens",
		"inputTokenLimit", "input_token_limit", "context_size",
	} {
		value, ok := entry[key]
		if !ok {
			continue
		}
		if n, ok := numberValue(value); ok && n > 0 {
			return &n
		}
	}
	return nil
}

// numberValue converts a JSON number (float64) or numeric string to int64.
func numberValue(value interface{}) (int64, bool) {
	switch v := value.(type) {
	case float64:
		return int64(v), true
	case int64:
		return v, true
	case int:
		return int64(v), true
	case string:
		if n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil {
			return n, true
		}
	}
	return 0, false
}
