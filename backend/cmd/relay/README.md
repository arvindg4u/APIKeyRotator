# Rotator relay

A small authenticated HTTP relay that lets the Cloudflare Worker make upstream
requests from a VM's public IP. The Worker cannot set a proxy on `fetch()`, so
it POSTs the request to this relay instead; the relay reconstructs the request,
dials the target from the VM, and streams the response back (SSE-safe).

The Worker's egress pool is **three paths**: this relay on Coding
(`137.23.40.66`), this relay on ARVIND (`137.23.45.104`), and direct Cloudflare
egress. The Docker/Go rotator's wireproxy egress to the same VMs is separate.

## Protocol

```
METHOD /relay
X-Relay-Auth: <shared secret>
X-Relay-Target: <encodeURIComponent(full target URL)>
(body and other headers are forwarded to the target)
```

- `GET /healthz` returns `{"ok":true,...}` without auth.
- Auth is a constant-time compare against `RELAY_SECRET`; the process refuses to
  start without it.
- Relay-origin failures carry `X-Relay-Error` so the Worker fails over to the
  next egress path instead of returning the error to the client.
- `RELAY_ALLOW_HOSTS` (optional, comma-separated suffixes) restricts targets,
  e.g. `.tokenharbor.ai,.openrouter.ai`. Empty = allow all (the relay is only
  reachable through the Cloudflare Tunnel and requires the secret).
- `RELAY_LISTEN` defaults to `127.0.0.1:18180`. Keep it on loopback.

## Build

```bash
cd backend
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o /tmp/rotator-relay ./cmd/relay
```

## Deploy (per VM)

```bash
sudo install -m 0755 /tmp/rotator-relay /usr/local/bin/rotator-relay
printf 'RELAY_LISTEN=127.0.0.1:18180\nRELAY_SECRET=%s\n' '<secret>' \
  | sudo tee /etc/rotator-relay.env >/dev/null
sudo chmod 600 /etc/rotator-relay.env
sudo cp backend/cmd/relay/rotator-relay.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now rotator-relay
```

Expose it with a Cloudflare Tunnel (one per VM) whose ingress points the
hostname at `http://127.0.0.1:18180`:

- `relay-coding.arvindg4u.dpdns.org` → Coding VM
- `relay-arvind.arvindg4u.dpdns.org` → ARVIND VM

The Worker needs `RELAY_URLS` (public, in `wrangler.jsonc`), `RELAY_SECRET`
(a Worker secret) and `RELAY_INCLUDE_DIRECT` (default `true`) set. See
`cloudflare/README.md`.

## Verify

```bash
# through the tunnel, with auth
curl -s https://relay-coding.arvindg4u.dpdns.org/relay \
  -H "X-Relay-Auth: <secret>" \
  -H "X-Relay-Target: $(python3 -c 'import urllib.parse;print(urllib.parse.quote("https://api.ipify.org",safe=""))')"
# -> 137.23.40.66
```