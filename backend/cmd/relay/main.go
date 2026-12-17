// Command relay is a small authenticated HTTP relay used by the Cloudflare
// Worker to give its upstream calls the egress IP of the machine it runs on.
//
// The Worker cannot set a proxy on fetch(), so instead it sends the request to
// this relay (over a Cloudflare Tunnel, so no inbound port is exposed). The
// relay rebuilds the request to the real target and streams the response back.
// Because the relay dials the target from the VM, the upstream sees the VM's
// public IP.
//
// Protocol:
//
//	METHOD /relay
//	X-Relay-Auth: <shared secret>
//	X-Relay-Target: <encodeURIComponent(full target URL)>
//	(body and all other headers are forwarded to the target)
//
// Security: it refuses to run without RELAY_SECRET and compares it in constant
// time. It is not a general-purpose open proxy — keep the tunnel hostname and
// secret private. Set RELAY_ALLOW_HOSTS to a comma-separated allowlist of host
// suffixes (e.g. ".tokenharbor.ai,.openrouter.ai") to restrict targets.
package main

import (
	"crypto/subtle"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"
)

func main() {
	listen := env("RELAY_LISTEN", "127.0.0.1:18180")
	secret := os.Getenv("RELAY_SECRET")
	if secret == "" {
		log.Fatal("RELAY_SECRET is required")
	}
	allowHosts := splitList(os.Getenv("RELAY_ALLOW_HOSTS"))

	transport := &http.Transport{
		Proxy:                 nil, // this process must egress directly, never via an ambient proxy
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   32,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 120 * time.Second,
		ExpectContinueTimeout: time.Second,
	}

	mux := http.NewServeMux()

	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"service":"rotator-relay"}`))
	})

	mux.HandleFunc("/relay", func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Relay-Auth")), []byte(secret)) != 1 {
			relayFail(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		raw := r.Header.Get("X-Relay-Target")
		if raw == "" {
			relayFail(w, "missing X-Relay-Target", http.StatusBadRequest)
			return
		}
		targetStr, err := url.QueryUnescape(raw)
		if err != nil {
			relayFail(w, "bad X-Relay-Target", http.StatusBadRequest)
			return
		}
		target, err := url.Parse(targetStr)
		if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
			relayFail(w, "invalid target URL", http.StatusBadRequest)
			return
		}
		if !hostAllowed(target.Hostname(), allowHosts) {
			relayFail(w, "target host not allowed", http.StatusForbidden)
			return
		}

		started := time.Now()
		proxy := &httputil.ReverseProxy{
			Transport:     transport,
			FlushInterval: -1, // stream immediately (SSE / LLM token streams)
			Rewrite: func(pr *httputil.ProxyRequest) {
				pr.Out.URL.Scheme = target.Scheme
				pr.Out.URL.Host = target.Host
				pr.Out.URL.Path = target.Path
				pr.Out.URL.RawPath = target.RawPath
				pr.Out.URL.RawQuery = target.RawQuery
				pr.Out.Host = target.Host

				// Never forward relay control headers or Cloudflare client
				// metadata to the upstream.
				pr.Out.Header.Del("X-Relay-Auth")
				pr.Out.Header.Del("X-Relay-Target")
				for _, h := range []string{
					"Cf-Connecting-Ip", "Cf-Ray", "Cf-Worker", "Cf-Ipcountry", "Cf-Visitor",
					"Cdn-Loop", "X-Real-Ip", "True-Client-Ip", "X-Forwarded-For",
					"X-Forwarded-Host", "X-Forwarded-Proto", "Forwarded",
				} {
					pr.Out.Header.Del(h)
				}
			},
			ModifyResponse: func(resp *http.Response) error {
				log.Printf("relay %s %s -> %d (%s)", r.Method, target.Host+target.Path, resp.StatusCode, time.Since(started).Round(time.Millisecond))
				return nil
			},
			ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
				log.Printf("relay %s %s -> error: %v", r.Method, target.Redacted(), err)
				w.Header().Set("X-Relay-Error", "upstream")
				http.Error(w, "relay upstream error", http.StatusBadGateway)
			},
		}
		proxy.ServeHTTP(w, r)
	})

	srv := &http.Server{
		Addr:              listen,
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
	}
	log.Printf("relay listening on %s (allow list: %v)", listen, allowHosts)
	log.Fatal(srv.ListenAndServe())
}

// relayFail signals a relay-origin failure (not an upstream response) so the
// Worker can fail over to another egress path.
func relayFail(w http.ResponseWriter, message string, code int) {
	w.Header().Set("X-Relay-Error", "relay")
	http.Error(w, message, code)
}

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func splitList(raw string) []string {
	var out []string
	for _, item := range strings.Split(raw, ",") {
		if item = strings.TrimSpace(strings.ToLower(item)); item != "" {
			out = append(out, item)
		}
	}
	return out
}

func hostAllowed(host string, allow []string) bool {
	if len(allow) == 0 {
		return true
	}
	host = strings.ToLower(host)
	for _, suffix := range allow {
		if host == strings.TrimPrefix(suffix, ".") || strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}
