# API Key Rotator

[English](README.md) | [中文简体](README_CN.md)

一个轻量级的API密钥管理和轮换服务，旨在提供一个简单、高效的解决方案。它通过智能的密钥池管理、自动故障转移和负载均衡功能，帮助开发者轻松管理API密钥。项目同时提供企业级的部署选项，以满足不同的使用场景。

## ✨ 主要功能

- 🔑 **API密钥管理**: 支持多个API密钥的集中管理，包括添加、删除、启用/禁用操作
- 🔄 **智能轮换**: 自动在多个密钥间轮换使用，避免单点故障和配额限制
- 🌐 **多API类型支持**: 同时支持通用REST API、LLM模型API（如OpenAI、Claude等）和搜索API（Tavily）
- 🎯 **代理服务**: 为不同类型的API提供统一的代理接口，简化客户端集成
- 🔎 **搜索 API 轮换**: 提供 Tavily 兼容的 `/search` 接口，在多个搜索账号间轮换；某个账号额度耗尽时将其挂起，自动改用下一个账号
- 🧰 **MCP 工具**: 通过 MCP Streamable HTTP 在 `/mcp/:slug` 暴露 Tavily 官方工具，方便 Agent 框架以 MCP 工具形式使用搜索
- 📊 **管理界面**: 基于 Vue 3 的现代化管理界面，支持深色/浅色主题、手机/平板/桌面自适应、中英双语、服务端脱敏密钥、密码确认导出，以及按服务或全局清除冷却中密钥
- 🔒 **安全认证**: JWT令牌认证和代理密钥验证
- 🏗️ **灵活架构**: 支持SQLite/MySQL数据库和内存/Redis缓存
- 🛰️ **出口 IP 池**: 通过多个 HTTP CONNECT 代理（例如 WireGuard 出口虚拟机）转发上游流量；请求在池内轮询，按 Key 保持粘性亲和，并自动冷却出错的出口 IP

## 🚀 接口抽象架构 + 优化构建

**本项目采用接口抽象架构配合分离式优化构建** - 根据需求选择合适的构建版本：

### 两种构建方案

| 构建 | 数据库 | 缓存 | 镜像大小 | 适用场景 | QPS支持 |
|------|--------|------|----------|----------|-------------|
| 🟢 **轻量级构建** | SQLite | 内存缓存 | ~50MB | 个人项目、小型应用 | < 5K |
| 🔴 **企业级构建** | MySQL | Redis | ~80MB | 企业应用、大型部署 | > 10K |

### 架构优势

- **接口抽象**: 业务逻辑与基础设施实现通过明确定义的接口进行清晰的分离
- **优化依赖**: 每个构建只包含必要的库文件
- **快速下载**: 更小的镜像便于快速部署
- **易于维护**: 轻量级和企业级功能分离明确
- **适配器模式**: 可插拔的数据库和缓存实现

### 🔧 快速开始

#### 🏗️ Docker构建部署

> **生产环境:** 不要在生产主机上使用下面的快速 `docker run` 示例。生产环境使用专用的 `run-rotator.sh`(仅监听回环地址、使用真实数据目录和真实 env 文件)。
> 生产上线与轮换步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

**轻量级版本（SQLite + 内存缓存）**
```bash
# 构建轻量级镜像
docker build -t api-key-rotator:latest .

# 运行容器
docker run -d \
  --name api-key-rotator \
  -p 8000:8000 \
  -v $(pwd)/data:/app/data \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_PASSWORD=your_admin_password \
  -e JWT_SECRET=your_very_secret_and_random_jwt_key \
  api-key-rotator:latest
```

**企业级版本（MySQL + Redis）**
```bash
# 构建企业级镜像
docker build -f Dockerfile.enterprise -t api-key-rotator:enterprise .

# 运行容器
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

#### 🐳 使用Docker Compose

**轻量级部署**
```bash
docker-compose up -d
```

**企业级部署**
```bash
docker-compose -f docker-compose.enterprise.yml up -d
```

### 📋 环境变量

| 变量名 | 描述 | 默认值 | 示例 |
|---|---|---|---|
| **通用** | | | |
| `BACKEND_PORT` | 后端服务监听的端口。 | `8000` | `8000` |
| `LOG_LEVEL` | 日志级别。 | `info` | `debug` |
| `ADMIN_USERNAME` | 管理员初始用户名。 | `admin` | `admin` |
| `ADMIN_PASSWORD` | 管理员初始密码。 | `your_admin_password` | `mysecretpassword` |
| `JWT_SECRET` | 用于生成JWT令牌的密钥。 | `your_very_secret...` | `a_long_random_string` |
| `GLOBAL_PROXY_KEYS` | 全局代理密钥，用逗号分隔。 | (空) | `key1,key2` |
| `PROXY_TIMEOUT` | 上游响应头超时（秒）。非流式响应体空闲超过该时长也会被关闭；SSE/LLM 流式响应体不受此空闲超时限制。 | `30` | `60` |
| `EGRESS_ENABLED` | 通过显式出口代理池转发上游请求,而不是直连。会忽略全局 `HTTP_PROXY`/`HTTPS_PROXY`。 | `false` | `true` |
| `EGRESS_ENDPOINTS` | HTTP CONNECT 代理端点。支持 JSON 数组(`[{"id":"oci","url":"http://172.17.0.1:18160"}]`)或简写(`oci=http://172.17.0.1:18160,other=http://...`)。请求会在池内轮询；详见下方出口选择说明。 | (空) | `http://172.17.0.1:18160` |
| `EGRESS_STICKY_SECONDS` | 同一个 Key 保持同一个出口端点的时长；设为 `0` 可关闭亲和。 | `900` | `1800` |
| `EGRESS_COOLDOWN_SECONDS` | 出口端点网络错误或 403 后的基础冷却时间(每次失败翻倍,上限 1 小时)。 | `300` | `600` |
| `EGRESS_COOLDOWN_ON_429` | 上游 429 时是否也冷却出口端点。通常关闭:429 一般是 Key/账号级别,不是 IP 级别。 | `false` | `true` |
| `KEY_COOLDOWN_SECONDS` | 上游返回 429 后该 Key 的冷却时长（秒）。上游返回 Retry-After 时以其为准。设置为 `0` 可关闭冷却。 | `60` | `120` |
| `KEY_MAX_COOLDOWN_SECONDS` | 单次冷却的上限（秒）。 | `1800` | `600` |
| `FREE_TIER_COOLDOWN_SECONDS` | 上游提示 Key 的免费模型额度用完、且正文里没有可解析的恢复时间时使用的兜底冷却(秒)。 | `43200` | `86400` |
| `FREE_TIER_MAX_COOLDOWN_SECONDS` | 免费额度冷却的上限。免费额度通常按滚动 7 天窗口恢复。 | `604800` | `604800` |
| `SEARCH_EXHAUSTED_COOLDOWN_SECONDS` | 搜索服务账号额度耗尽 (Tavily 432/433) 后的冷却时长。额度按月恢复且错误里没有恢复时间戳, 因此用定时冷却自动恢复。 | `86400` | `43200` |
| `SEARCH_EXHAUSTED_MAX_COOLDOWN_SECONDS` | 搜索额度冷却的上限。 | `604800` | `604800` |
| `CREDITS_EXHAUSTED_COOLDOWN_SECONDS` | 上游 Key/账号额度耗尽或需要付款 (HTTP 402, 例如 ElevenLabs `insufficient_credits`) 后的冷却时长。会切换到下一个账号的 Key，冷却到期后自动恢复。 | `86400` | `86400` |
| `CREDITS_EXHAUSTED_MAX_COOLDOWN_SECONDS` | 额度/付款冷却的上限。 | `604800` | `604800` |
| `UPSTREAM_USER_AGENT` | 客户端未携带 User-Agent 时转发给上游的 UA。Go 的默认 UA（`Go-http-client/1.1`）会被很多 WAF/CDN 拦截并返回 403，请求根本到不了模型。 | `Mozilla/5.0 (compatible; APIKeyRotator/1.0...)` | `curl/8.4.0` |
| `WAF_RETRY_USER_AGENT` | 上游返回 WAF/CDN 拦截页（403/401 且响应体不是 JSON）时，用这个 UA 把同一个 Key 再试一次。拦截是请求指纹（通常是客户端自己的 UA）的问题，换 Key 解决不了。置空则不做这次重试。 | `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/125.0.0.0 Safari/537.36` | `curl/8.4.0` |
| `UPSTREAM_WAF_RETRY` | 设为 `false` 可以完全关闭拦截页重试。 | `true` | `false` |
| `PROXY_PUBLIC_BASE_URL` | 服务的公共访问URL。 | `http://localhost:8000` | `https://your.domain.com` |
| **数据库** | | | |
| `DB_TYPE` | 数据库类型。 | `sqlite` | `mysql` |
| `DATABASE_PATH` | SQLite数据库文件路径。 | `/app/data/rotator.db` | |
| `DB_HOST` | MySQL主机。 | | `localhost` |
| `DB_USER` | MySQL用户名。 | | `dbuser` |
| `DB_PASSWORD` | MySQL密码。 | | `dbpass` |
| `DB_NAME` | MySQL数据库名。 | | `rotator_db` |
| `DB_PORT` | MySQL端口。 | | `3306` |
| `DATABASE_URL` | 数据库连接字符串 (优先)。 | | `mysql://...` |
| **缓存** | | | |
| `CACHE_TYPE` | 缓存类型。 | `memory` | `redis` |
| `REDIS_HOST` | Redis主机。 | | `localhost` |
| `REDIS_PORT` | Redis端口。 | | `6379` |
| `REDIS_PASSWORD` | Redis密码。 | | (空) |
| `REDIS_URL` | Redis连接字符串 (优先)。 | | `redis://...` |

> **出口选择。** 当 `EGRESS_ENABLED=true` 时，选择器从轮转后的下标开始扫描，并选取在途请求数最少的端点：因此顺序请求会在池内轮询，而并发的突发请求仍会尽量每个端点各分一个。在 `EGRESS_STICKY_SECONDS` 之内，同一个 Key 会保持它用过的端点，单个会话中途不会频繁切换 IP。网络错误或 `403` 会冷却该端点（`EGRESS_COOLDOWN_SECONDS`，每次失败翻倍，上限 1 小时）；当所有端点都在冷却时，复用最快恢复的那个。全局 `HTTP_PROXY`/`HTTPS_PROXY` 会被忽略。

### 🏗️ 项目结构

项目分为两大部分：`backend`（Go语言实现的核心API服务）和 `frontend`（Vue.js实现的管理界面）。每个部分都有其独立的`README.md`文件，其中包含更详细的结构说明。

- `backend/`: 后端服务，负责API代理、密钥管理和认证。
- `frontend/`: 前端应用，提供一个用户友好的Web界面来管理代理配置和密钥。
- `cloudflare/`: 可选的无服务器实现（Worker + D1 + Durable Object），提供相同的 `/llm`、`/proxy`、`/search` 和 `/mcp` 接口；详见 `cloudflare/README.md`。ElevenLabs OAuth MCP 账号管理仅在 Cloudflare Worker 部署中可用；Go 后端仅支持基于 API Key 的 ElevenLabs 预设。
- `Dockerfile`: 用于构建轻量级版本的Docker镜像。
- `Dockerfile.enterprise`: 用于构建企业级版本的Docker镜像。
- `docker-compose.yml`: 用于快速部署轻量级版本。
- `docker-compose.enterprise.yml`: 用于快速部署企业级版本。

### 🛠️ 技术栈

- **后端**: Go + Gin框架 + GORM ORM
- **前端**: Vue 3 + JavaScript + Lucide Vue + Vue Router + 轻量自定义 i18n
- **数据库**: MySQL 8.0+（企业级）/ SQLite（轻量级）
- **缓存**: Redis 6.0+（企业级）/ 内存缓存（轻量级）
- **容器化**: Docker + Docker Compose
- **架构**: 接口抽象 + 适配器模式

### 📖 使用示例

以配置 `OpenRouter` 为例，您可以进行如下设置：

1.  在管理界面创建一个新的代理配置。
2.  **服务标识 (Slug)**: 填入 `openai-openrouter` (可自定义)。
3.  **API 格式**: 选择 `OpenAI Compatible`。
4.  **目标 Base URL**: 填入 `https://openrouter.ai/api/v1`。
5.  添加您的 `OpenRouter` API 密钥到此配置的密钥池中。

配置完成后，您就可以在任何兼容OpenAI的客户端（例如 `Cherry Studio`）中使用了。将客户端的 `Base URL` 或 `API Endpoint` 设置为：

```
${PROXY_PUBLIC_BASE_URL}/llm/openai-openrouter
```

并将 `API 密钥` 字段填写为您在环境变量 `GLOBAL_PROXY_KEYS` 中设置的全局代理密钥。

- `${PROXY_PUBLIC_BASE_URL}` 是您为服务配置的公共访问地址 (例如 `http://localhost:8000`)。
- `/llm/openai-openrouter` 中的 `openai-openrouter` 对应您设置的 **服务标识 (Slug)**。

您也可以直接使用 `curl` 进行测试：
```bash
# 使用 curl 调用代理接口
curl -X POST ${PROXY_PUBLIC_BASE_URL}/llm/openai-openrouter/v1/chat/completions \
-H "Authorization: Bearer ${GLOBAL_PROXY_KEYS}" \
-H "Content-Type: application/json" \
-d '{
  "model": "google/gemini-flash-1.5",
  "messages": [{"role": "user", "content": "Hello!"}],
  "stream": false
}'
```

#### 🎙️ ElevenLabs 服务商预设 — `/proxy`

创建一个 **通用API** 配置，**服务商** 选择 `ElevenLabs`，然后为每个 ElevenLabs 账号/工作区添加一个 service-account API Key。预设固定使用 `https://api.elevenlabs.io`，注入原始 `xi-api-key` 头，支持任意 HTTP method/path，并在 `401`/`403`/`429`/`402` 时轮换：

```bash
curl -X POST ${PROXY_PUBLIC_BASE_URL}/proxy/elevenlabs/v1/text-to-speech/<voice_id> \
  -H "X-Proxy-Key: ${GLOBAL_PROXY_KEYS}" \
  -H "Content-Type: application/json" \
  -d '{"text": "Hello from the key pool", "model_id": "eleven_v4"}' \
  --output speech.mp3
```

`402 insufficient_credits` 会按 `CREDITS_EXHAUSTED_COOLDOWN_SECONDS`（默认 24 小时）挂起该账号，并立即尝试下一个账号的 Key。slug 之后的路径原样转发，因此 `/v1/models`、`/v1/voices`、TTS、agents 等都可以复用同一个配置。

#### 🔎 搜索 API（Tavily）— `/search`

创建一个配置：**服务类型** 选择 Search API，**服务标识 (Slug)** 填入 `tavily`，提供商选择 `Tavily`，然后把一个或多个 Tavily 账号密钥加入该配置的密钥池。调用方式与 Tavily API 完全一致，用全局代理密钥充当 api_key：

```bash
curl -X POST ${PROXY_PUBLIC_BASE_URL}/search/tavily/search \
  -H "Authorization: Bearer ${GLOBAL_PROXY_KEYS}" \
  -H "Content-Type: application/json" \
  -d '{"query": "opencode agent harness", "max_results": 3}'
```

slug 之后的路径会原样转发给 Tavily（`/search`、`/extract`、`/crawl`、`/map` 等），处理器每次尝试都会注入一个轮换后的 `Authorization: Bearer tvly-...`。错误映射：`429`/`434` → 短暂冷却；**`432`/`433`（套餐 / 按量额度耗尽）→ 按 `SEARCH_EXHAUSTED_COOLDOWN_SECONDS`（默认 24 小时）挂起该账号并改用下一个**；`401`/`403` → 密钥失效；`400`/`422` → 原样返回给调用方。额度按月恢复且错误里没有恢复时间，因此采用定时、自愈式的冷却——某个账号用尽不会拖垮整个接口。

#### 🧰 MCP 工具 — `/mcp`

将 MCP 客户端指向 `${PROXY_PUBLIC_BASE_URL}/mcp/<slug>`（例如 `/mcp/tavily`），并带上全局代理密钥：

```
URL:     https://your.domain.com/mcp/tavily
Headers: Authorization: Bearer ${GLOBAL_PROXY_KEYS}
```

它使用 MCP **Streamable HTTP** 传输——基于 `POST` 的 JSON-RPC 2.0，返回 `application/json`，协议版本 `2025-06-18`（`GET` 返回 `405`，通知类消息返回 `202`）——并暴露 Tavily 官方工具：

| 工具 | Tavily 端点 |
|---|---|
| `tavily_search` | `/search` |
| `tavily_extract` | `/extract` |
| `tavily_crawl` | `/crawl` |
| `tavily_map` | `/map` |
| `tavily_research` | `/research`（异步，轮询至完成，上限约 10 分钟） |
| `tavily_feedback` | `/feedback` |

每次工具调用都复用与 `/search` 相同的密钥轮换和额度冷却。`tavily_research` 是账号级的：创建任务的密钥会服务之后所有的轮询（中途换 Key 会返回 `404`）。

### 🐳 部署选项

#### 构建选项说明

| 构建类型 | Dockerfile | 数据库 | 缓存 | 镜像大小 | 适用场景 |
|---------|------------|--------|------|----------|----------|
| 轻量级 | `Dockerfile` | SQLite | 内存 | ~50MB | 个人开发、小型部署 |
| 企业级 | `Dockerfile.enterprise` | MySQL | Redis | ~80MB | 生产环境、大型应用 |

#### 生产环境部署建议

**数据持久化配置**
```bash
# 确保数据持久化
-v $(pwd)/data:/app/data          # SQLite数据库文件
-v $(pwd)/logs:/app/logs          # 应用日志
```

**环境变量管理**
```bash
# 创建环境变量文件
cat > .env << EOF
ADMIN_USERNAME=admin
ADMIN_PASSWORD=your_secure_password
JWT_SECRET=your_very_secret_key
GLOBAL_PROXY_KEYS=your_proxy_key_1,proxy_key_2
EOF

# 使用环境变量文件启动
docker run --env-file .env api-key-rotator:latest
```


### 🔒 安全

- 所有代理请求需要 `X-Proxy-Key` 头部认证
- 管理界面需要用户名密码认证
- 生产环境中应妥善保护环境变量
- 数据库密码和API密钥应加密存储

### 📈 性能

- **轻量级**: < 50MB镜像大小，快速启动，资源占用少
- **企业级**: < 80MB镜像大小，高并发，可扩展架构
- **API响应**: 正常负载下大多数操作 < 100ms

### 🤝 贡献

1. Fork 本仓库
2. 创建功能分支
3. 进行更改
4. 如适用，添加测试
5. 提交拉取请求

### 📄 许可证

本项目采用 MIT 许可证 - 详情请参阅 [LICENSE](LICENSE) 文件。
