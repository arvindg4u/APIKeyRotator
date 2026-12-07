package services

import (
	"net/http"
	"strings"
	"time"
)

// SearchErrorClass classifies an upstream search-provider response so the
// rotation loop knows whether to retry with another key, and for how long to
// cool the key that failed.
type SearchErrorClass int

const (
	// SearchErrorOK is a non-retryable response (success or a client error).
	SearchErrorOK SearchErrorClass = iota
	// SearchErrorTransient is a temporary throttle (rate limit / capacity).
	SearchErrorTransient
	// SearchErrorCreditsExhausted means the account is out of credits/quota.
	SearchErrorCreditsExhausted
	// SearchErrorBadKey means the key is invalid or disabled.
	SearchErrorBadKey
	// SearchErrorClient is a request error that belongs to the caller, not the key.
	SearchErrorClient
)

// SearchError is the classification of a search upstream response.
type SearchError struct {
	Class SearchErrorClass
	Wait  time.Duration
}

// Retryable reports whether another key should be tried.
func (e SearchError) Retryable() bool {
	switch e.Class {
	case SearchErrorTransient, SearchErrorCreditsExhausted, SearchErrorBadKey:
		return true
	default:
		return false
	}
}

// SearchProvider adapts a search API: how to authenticate and how to classify
// its error responses. Only Tavily is implemented in v1; the interface keeps
// room for Brave / Serper / Google CSE.
type SearchProvider interface {
	Name() string
	DefaultBaseURL() string
	InjectKey(headers map[string]string, key string)
	Classify(status int, header http.Header, body []byte) SearchError
}

// GetSearchProvider resolves a provider from the config's api_format value.
// Unknown/empty values fall back to Tavily.
func GetSearchProvider(apiFormat string) SearchProvider {
	switch strings.ToLower(strings.TrimSpace(apiFormat)) {
	default:
		return tavilyProvider{}
	}
}

type tavilyProvider struct{}

func (tavilyProvider) Name() string { return "tavily" }

func (tavilyProvider) DefaultBaseURL() string { return "https://api.tavily.com" }

// Tavily expects `Authorization: Bearer tvly-...`.
func (tavilyProvider) InjectKey(headers map[string]string, key string) {
	headers["Authorization"] = "Bearer " + key
}

// Tavily status codes (docs.tavily.com/documentation/rate-limits):
//
//	429 rate limit, 434 flex-tier capacity -> transient (Retry-After)
//	432 key/plan usage limit, 433 pay-as-you-go limit -> credits exhausted
//	401 / 403 -> bad key
//	400 / 422 -> client request error (pass through)
func (tavilyProvider) Classify(status int, header http.Header, body []byte) SearchError {
	switch status {
	case http.StatusTooManyRequests: // 429
		return SearchError{Class: SearchErrorTransient, Wait: ParseRetryAfter(header, body)}
	case 434: // Flex tier capacity (transient, not a key problem)
		return SearchError{Class: SearchErrorTransient, Wait: ParseRetryAfter(header, body)}
	case 432, 433: // plan / pay-as-you-go usage limit exceeded
		return SearchError{Class: SearchErrorCreditsExhausted}
	case http.StatusUnauthorized, http.StatusForbidden: // 401 / 403
		return SearchError{Class: SearchErrorBadKey}
	case http.StatusBadRequest, http.StatusUnprocessableEntity: // 400 / 422
		return SearchError{Class: SearchErrorClient}
	default:
		return SearchError{Class: SearchErrorOK}
	}
}
