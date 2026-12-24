# API Key Rotator

[English](README.md) | [中文简体](README_CN.md)

A lightweight API key management and rotation service designed to provide a simple and efficient solution. It helps developers easily manage API keys through intelligent key pool management, automatic failover, and load balancing. The project also offers enterprise-level deployment options to suit different use cases.

## ✨ Key Features

- 🔑 **API Key Management**: Centralized management of multiple API keys with add, delete, enable/disable operations
- 🔄 **Smart Rotation**: Automatic rotation between multiple keys to avoid single points of failure and quota limits
- 🌐 **Multi-API Support**: Supports generic REST APIs, LLM model APIs (like OpenAI, Claude, etc.) and search APIs (Tavily)
- 🎯 **Proxy Service**: Unified proxy interface for different API types, simplifying client integration
- 🔎 **Search API Rotator**: A Tavily-compatible `/search` endpoint that rotates a pool of search accounts, parking a key whose plan/credit quota runs out and continuing on the next account
- 🧰 **MCP Tools**: Expose the official Tavily tools over MCP Streamable HTTP at `/mcp/:slug`, so an agent harness consumes search as MCP tools
- 📊 **Management Interface**: Modern Vue 3 admin UI with dark/light themes, responsive mobile/tablet/desktop layouts, bilingual support (English/Chinese), server-masked keys, password-confirmed key export, and status controls to clear cooling keys per service or globally
- 🔒 **Secure Authentication**: JWT token authentication and proxy key verification
- 🏗️ **Flexible Architecture**: Supports SQLite/MySQL databases and memory/Redis caching
- 🛰️ **Egress IP Pool**: Route upstream traffic through multiple HTTP CONNECT proxies (for example WireGuard egress VMs); requests round-robin across the pool with sticky per-key affinity and automatic cooldown of a failing egress IP

## 🚀 Interface Abstraction Architecture + Optimized Builds

**This project uses interface abstraction architecture with separate optimized builds** - choose the right build for your needs:

### Two Build Options

| Build | Database | Cache | Image Size | Use Case | QPS Support |
|------|--------|------|----------|----------|-------------|
| 🟢 **Lightweight Build** | SQLite | Memory Cache | ~50MB | Personal Projects, Small Applications | < 5K |
| 🔴 **Enterprise Build** | MySQL | Redis | ~80MB | Business Applications, Large Deployments | > 10K |

### Architecture Benefits

- **Interface Abstraction**: Clean separation between business logic and infrastructure implementations
- **Optimized Dependencies**: Each build only includes necessary libraries
- **Faster Downloads**: Smaller images for quick deployment
- **Easy Maintenance**: Clear separation between lightweight and enterprise features
- **Adapter Pattern**: Pluggable database and cache implementations

### 🔧 Quick Start

#### 🏗️ Docker Build & Deployment

> **Production:** do not use the quick-start `docker run` example below on the production host.
> Production has a dedicated `run-rotator.sh` (loopback binding, real data dir, real env file).
> Follow [DEPLOYMENT.md](DEPLOYMENT.md) for the production cutover and rotation procedure.

**Lightweight Version (SQLite + Memory Cache)**
```bash
# Build lightweight image
docker build -t api-key-rotator:latest .

# Run container
docker run -d \
  --name api-key-rotator \
  -p 8000:8000 \
  -v $(pwd)/data:/app/data \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_PASSWORD=your_admin_password \
  -e JWT_SECRET=your_very_secret_and_random_jwt_key \
  api-key-rotator:latest
```

**Enterprise Version (MySQL + Redis)**
```bash
# Build enterprise image
docker build -f Dockerfile.enterprise -t api-key-rotator:enterprise .

# Run container
docker run -d \
  --name api-key-rotator \
  -p 8000:8000 \
  -e DB_TYPE=mysql \
  -e DB_HOST=your_mysql_host \
  -e DB_USER=your_db_user \
  -e DB_PASSWORD=your_db_password \
  -e DB_NAME=api_key_rotator \
  -e CACHE_TYPE=redis \
  -e REDIS_HOST=your_redis_host \
  -e REDIS_PORT=6379 \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_PASSWORD=your_admin_password \
  -e JWT_SECRET=your_very_secret_and_random_jwt_key \
  api-key-rotator:enterprise
```

#### 🐳 Using Docker Compose

**Lightweight Deployment**
```bash
docker-compose up -d
```

**Enterprise Deployment**
```bash
docker-compose -f docker-compose.enterprise.yml up -d
```

### 📋 Environment Variables

| Variable | Description | Default | Example |
|---|---|---|---|
| **General** | | | |
| `BACKEND_PORT` | Port for the backend service. | `8000` | `8000` |
| `LOG_LEVEL` | Logging level. | `info` | `debug` |
| `ADMIN_USERNAME` | Initial admin username. | `admin` | `admin` |
| `ADMIN_PASSWORD` | Initial admin password. | `your_admin_password` | `mysecretpassword` |
| `JWT_SECRET` | Secret key for JWT tokens. | `your_very_secret...` | `a_long_random_string` |
| `GLOBAL_PROXY_KEYS` | Global proxy keys, comma-separated. | (empty) | `key1,key2` |
| `PROXY_TIMEOUT` | Upstream response-header timeout in seconds. Non-stream response bodies are also closed if idle for this long; SSE/LLM stream bodies are exempt. | `30` | `60` |
| `EGRESS_ENABLED` | Route upstream requests through an explicit egress proxy pool instead of connecting directly. A global `HTTP_PROXY`/`HTTPS_PROXY` is ignored. | `false` | `true` |
| `EGRESS_ENDPOINTS` | HTTP CONNECT proxy endpoints. JSON array (`[{"id":"oci","url":"http://172.17.0.1:18160"}]`) or shorthand (`oci=http://172.17.0.1:18160,other=http://...`). Requests round-robin across the pool; see the egress selection note below. | (empty) | `http://172.17.0.1:18160` |
| `EGRESS_STICKY_SECONDS` | How long a key keeps the same egress endpoint before the round-robin selector may move it. `0` disables the affinity. | `900` | `1800` |
| `EGRESS_COOLDOWN_SECONDS` | Base cooldown for an egress endpoint after a network error or 403 (doubles per failure, capped at 1h). | `300` | `600` |
| `EGRESS_COOLDOWN_ON_429` | Also cool an egress endpoint on upstream 429s. Usually off: 429 is key/account scoped, not IP scoped. | `false` | `true` |
| `KEY_COOLDOWN_SECONDS` | How long a key is deprioritized after the upstream returns 429. A `Retry-After` from the upstream wins over this. `0` disables cooldown. | `60` | `120` |
| `KEY_MAX_COOLDOWN_SECONDS` | Upper bound for a single cooldown. | `1800` | `600` |
| `FREE_TIER_COOLDOWN_SECONDS` | Fallback cooldown when an upstream says the key's free-model allowance is exhausted and no reset time can be parsed. | `43200` | `86400` |
| `FREE_TIER_MAX_COOLDOWN_SECONDS` | Upper bound for a free-tier exhaustion cooldown. Free allowances usually reset on a rolling 7-day window. | `604800` | `604800` |
| `SEARCH_EXHAUSTED_COOLDOWN_SECONDS` | Cooldown for a search-provider key whose account is out of credits (Tavily 432/433). The quota is monthly and the error has no reset time, so this is a timed, self-healing cooldown. | `86400` | `43200` |
| `SEARCH_EXHAUSTED_MAX_COOLDOWN_SECONDS` | Upper bound for a search-exhaustion cooldown. | `604800` | `604800` |
| `CREDITS_EXHAUSTED_COOLDOWN_SECONDS` | Cooldown for an upstream key/account whose credits are exhausted or payment is required (HTTP 402, e.g. ElevenLabs `insufficient_credits`). Rotates to the next account's key and self-heals after the cooldown. | `86400` | `86400` |
| `CREDITS_EXHAUSTED_MAX_COOLDOWN_SECONDS` | Upper bound for a credits/payment-required cooldown. | `604800` | `604800` |
| `UPSTREAM_USER_AGENT` | User-Agent sent upstream when the client does not send one. The Go default (`Go-http-client/1.1`) is blocked by many WAFs/CDNs with a 403 before the request reaches the model. | `Mozilla/5.0 (compatible; APIKeyRotator/1.0...)` | `curl/8.4.0` |
| `WAF_RETRY_USER_AGENT` | User-Agent used to retry the same key once when the upstream answers with a WAF/CDN block page (403/401 with a non-JSON body). The block is a request-fingerprint problem — usually the client's own User-Agent — so switching keys cannot fix it. Empty disables the retry. | `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/125.0.0.0 Safari/537.36` | `curl/8.4.0` |
| `UPSTREAM_WAF_RETRY` | Set to `false` to turn the block-page retry off entirely. | `true` | `false` |
| `PROXY_PUBLIC_BASE_URL` | Public access URL for the service. | `http://localhost:8000` | `https://your.domain.com` |
| **Database** | | | |
| `DB_TYPE` | Database type. | `sqlite` | `mysql` |
| `DATABASE_PATH` | Path for SQLite database file. | `/app/data/rotator.db` | |
| `DB_HOST` | MySQL host. | | `localhost` |
| `DB_USER` | MySQL username. | | `dbuser` |
| `DB_PASSWORD` | MySQL password. | | `dbpass` |
| `DB_NAME` | MySQL database name. | | `rotator_db` |
| `DB_PORT` | MySQL port. | | `3306` |
| `DATABASE_URL` | Database connection string (priority). | | `mysql://...` |
| **Cache** | | | |
| `CACHE_TYPE` | Cache type. | `memory` | `redis` |
| `REDIS_HOST` | Redis host. | | `localhost` |
| `REDIS_PORT` | Redis port. | | `6379` |
| `REDIS_PASSWORD` | Redis password. | | (empty) |
| `REDIS_URL` | Redis connection string (priority). | | `redis://...` |

> **Egress selection.** With `EGRESS_ENABLED=true`, the selector starts scanning from a rotating index and picks the endpoint with the fewest in-flight requests, so sequential requests fan out across the pool while an overlapping burst still balances one-per-endpoint. Within `EGRESS_STICKY_SECONDS` a key keeps the endpoint it used, so a single session does not hop IPs mid-flight. A network error or `403` cools that endpoint (`EGRESS_COOLDOWN_SECONDS`, doubling per failure, capped at 1h); when every endpoint is cooling, the one that recovers soonest is reused. A global `HTTP_PROXY`/`HTTPS_PROXY` is deliberately ignored.

### 🏗️ Project Structure

The project is divided into two main parts: `backend` (a core API service written in Go) and `frontend` (a management interface built with Vue.js). Each part has its own `README.md` file with a more detailed structure description.

- `backend/`: The backend service responsible for API proxying, key management, and authentication.
- `frontend/`: The frontend application that provides a user-friendly web interface for managing proxy configurations and keys.
- `cloudflare/`: Optional free-plan reimplementation (Worker + D1 + Durable Object) that serves the same `/llm`, `/proxy`, `/search` and `/mcp` endpoints; see `cloudflare/README.md`. ElevenLabs OAuth MCP account management is available only in the Cloudflare Worker deployment; the Go backend supports the API-key-based ElevenLabs preset.
- `Dockerfile`: Used to build the Docker image for the lightweight version.
- `Dockerfile.enterprise`: Used to build the Docker image for the enterprise version.
- `docker-compose.yml`: For quick deployment of the lightweight version.
- `docker-compose.enterprise.yml`: For quick deployment of the enterprise version.

### 🛠️ Tech Stack

- **Backend**: Go + Gin Framework + GORM ORM
- **Frontend**: Vue 3 + JavaScript + Lucide Vue + Vue Router + lightweight custom i18n
- **Database**: MySQL 8.0+ (Enterprise) / SQLite (Lightweight)
- **Cache**: Redis 6.0+ (Enterprise) / Memory Cache (Lightweight)
- **Containerization**: Docker + Docker Compose
- **Architecture**: Interface Abstraction + Adapter Pattern

### 📖 Usage Example

Let's take `OpenRouter` as an example. You can set it up as follows:

1.  Create a new proxy configuration in the management interface.
2.  **Service Slug**: Enter `openai-openrouter` (customizable).
3.  **API Format**: Select `OpenAI Compatible`.
4.  **Target Base URL**: Enter `https://openrouter.ai/api/v1`.
5.  Add your `OpenRouter` API keys to the key pool for this configuration.

Once configured, you can use it in any OpenAI-compatible client (e.g., `Cherry Studio`). Set the client's `Base URL` or `API Endpoint` to:

```
${PROXY_PUBLIC_BASE_URL}/llm/openai-openrouter
```

And fill the `API Key` field with the global proxy key you set in the `GLOBAL_PROXY_KEYS` environment variable.

- `${PROXY_PUBLIC_BASE_URL}` is the public access address you configure for the service (e.g., `http://localhost:8000`).
- The `openai-openrouter` in `/llm/openai-openrouter` corresponds to the **Service Slug** you set.

You can also test it directly with `curl`:
```bash
# Call the proxy endpoint using curl
curl -X POST ${PROXY_PUBLIC_BASE_URL}/llm/openai-openrouter/v1/chat/completions \
-H "Authorization: Bearer ${GLOBAL_PROXY_KEYS}" \
-H "Content-Type: application/json" \
-d '{
  "model": "google/gemini-flash-1.5",
  "messages": [{"role": "user", "content": "Hello!"}],
  "stream": false
}'
```

#### 🎙️ ElevenLabs provider preset — `/proxy`

Create a **Generic API** config, set **Provider** = `ElevenLabs`, and add one service-account API key per ElevenLabs account/workspace. The preset uses `https://api.elevenlabs.io`, injects the raw `xi-api-key` header, accepts any HTTP method/path, and rotates on `401`/`403`/`429`/`402`:

```bash
curl -X POST ${PROXY_PUBLIC_BASE_URL}/proxy/elevenlabs/v1/text-to-speech/<voice_id> \
  -H "X-Proxy-Key: ${GLOBAL_PROXY_KEYS}" \
  -H "Content-Type: application/json" \
  -d '{"text": "Hello from the key pool", "model_id": "eleven_v4"}' \
  --output speech.mp3
```

`402 insufficient_credits` parks that account for `CREDITS_EXHAUSTED_COOLDOWN_SECONDS` (default 24h) and immediately tries the next account's key. The path after the slug is forwarded unchanged, so `/v1/models`, `/v1/voices`, TTS, agents, etc. all work through the same config.

#### 🔎 Search API (Tavily) — `/search`

Create a config with **Service Type** = Search API, **Service Slug** = `tavily` and provider `Tavily`, then add one or more Tavily account keys to its pool. Call it exactly like the Tavily API, using the global proxy key as the api_key:

```bash
curl -X POST ${PROXY_PUBLIC_BASE_URL}/search/tavily/search \
  -H "Authorization: Bearer ${GLOBAL_PROXY_KEYS}" \
  -H "Content-Type: application/json" \
  -d '{"query": "opencode agent harness", "max_results": 3}'
```

The path after the slug is forwarded to Tavily unchanged (`/search`, `/extract`, `/crawl`, `/map`, …), and the handler injects a rotated `Authorization: Bearer tvly-...` per attempt. Error mapping: `429`/`434` → transient cooldown; **`432`/`433` (plan / pay-as-you-go quota) → parked for `SEARCH_EXHAUSTED_COOLDOWN_SECONDS` (default 24h)** and the next account is used; `401`/`403` → bad key; `400`/`422` → returned to the caller unchanged. The quota is monthly and the error has no reset time, so the cooldown is timed and self-healing — a spent account does not take the endpoint down.

#### 🧰 MCP Tools — `/mcp`

Point an MCP client at `${PROXY_PUBLIC_BASE_URL}/mcp/<slug>` (e.g. `/mcp/tavily`) with the global proxy key:

```
URL:     https://your.domain.com/mcp/tavily
Headers: Authorization: Bearer ${GLOBAL_PROXY_KEYS}
```

It speaks the MCP **Streamable HTTP** transport — JSON-RPC 2.0 over `POST` with `application/json` responses, protocol version `2025-06-18` (`GET` answers `405`, notifications answer `202`) — and serves the official Tavily tools:

| Tool | Tavily endpoint |
|---|---|
| `tavily_search` | `/search` |
| `tavily_extract` | `/extract` |
| `tavily_crawl` | `/crawl` |
| `tavily_map` | `/map` |
| `tavily_research` | `/research` (async, polled to completion, bounded ~10 min) |
| `tavily_feedback` | `/feedback` |

Every tool call goes through the same key rotation and credit cooldowns as `/search`. `tavily_research` is account-scoped: the key that created the task serves every poll (rotating mid-task would return `404`).

### 🐳 Deployment Options

#### Build Options Description

| Build Type | Dockerfile | Database | Cache | Image Size | Use Case |
|-----------|------------|---------|-------|------------|----------|
| Lightweight | `Dockerfile` | SQLite | Memory | ~50MB | Personal development, small deployments |
| Enterprise | `Dockerfile.enterprise` | MySQL | Redis | ~80MB | Production environment, large applications |

#### Production Environment Recommendations

**Data Persistence Configuration**
```bash
# Ensure data persistence
-v $(pwd)/data:/app/data          # SQLite database files
-v $(pwd)/logs:/app/logs          # Application logs
```

**Environment Variable Management**
```bash
# Create environment variable file
cat > .env << EOF
ADMIN_USERNAME=admin
ADMIN_PASSWORD=your_secure_password
JWT_SECRET=your_very_secret_key
GLOBAL_PROXY_KEYS=your_proxy_key_1,proxy_key_2
EOF

# Start with environment file
docker run --env-file .env api-key-rotator:latest
```

### 🔒 Security

- All proxy requests require `X-Proxy-Key` header authentication
- Admin interface requires username/password authentication
- Environment variables should be properly secured in production
- Database passwords and API keys should be encrypted

### 📈 Performance

- **Lightweight**: < 50MB image size, fast startup, minimal resource usage
- **Enterprise**: < 80MB image size, high concurrency, scalable architecture
- **API Response**: < 100ms for most operations under normal load

### 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests if applicable
5. Submit a pull request

### 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
