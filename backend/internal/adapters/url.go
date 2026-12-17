package adapters

import "strings"

// joinUpstreamURL joins a configured base URL with the client's action path,
// removing a duplicated leading version segment.
//
// SDKs commonly append /v1/... (or /v1beta/...) even when the configured base
// already ends with that version, which would otherwise produce /v1/v1/... or
// /v1beta/v1beta/.... When the base ends with /<version>, strip the matching
// leading segment(s) from the action. This mirrors what the OpenAI adapter has
// always done and applies the same rule to the Anthropic and Gemini adapters.
func joinUpstreamURL(base, action string) string {
	base = strings.TrimSuffix(strings.TrimSpace(base), "/")
	action = strings.TrimPrefix(strings.TrimSpace(action), "/")

	for _, version := range []string{"v1beta", "v1"} {
		if !strings.HasSuffix(base, "/"+version) {
			continue
		}
		for action == version || strings.HasPrefix(action, version+"/") {
			if action == version {
				action = ""
				break
			}
			action = strings.TrimPrefix(strings.TrimPrefix(action, version), "/")
		}
	}

	if action == "" {
		return base
	}
	return base + "/" + action
}
