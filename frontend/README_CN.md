# API Key Rotator - 前端管理界面

[English](README.md) | [中文简体](README_CN.md)

这是为 **API Key Rotator** 项目配套开发的前端管理后台。它提供了一个简洁、直观的用户界面，用于完成所有代理服务的配置和密钥管理。

<img width="2334" height="585" alt="frontend_zh" src="https://github.com/user-attachments/assets/2dc5ee98-7b7a-466d-b455-f2f97bb1328c" />

## 技术栈

*   **框架**: [Vue 3](https://vuejs.org/) (使用 Composition API 和 `<script setup>`)
*   **构建工具**: [Vite](https://vitejs.dev/)
*   **图标**: [Lucide Vue](https://lucide.dev/guide/packages/lucide-vue-next) (`@lucide/vue`)
*   **路由**: [Vue Router 4](https://router.vuejs.org/)
*   **HTTP请求**: 原生 `fetch` + 轻量封装
*   **国际化 (i18n)**: 轻量响应式加载器（`en` / `zh-CN`），不依赖运行时框架

## 功能列表

*   **用户认证**: 基于`.env`配置的后台登录与登出功能。
*   **现代化响应式界面**: 深色/浅色主题切换并持久化偏好，全新侧边栏与顶栏、骨架屏加载，适配桌面/平板/手机。
*   **仪表盘**: 服务统计、实时搜索、类型筛选、复制地址、编辑、删除、模型列表与 OAuth 账号操作。
*   **服务配置CRUD**:
    *   **创建**: 通过动态表单创建新的通用API、LLM API或搜索API服务。
    *   **读取**: 实时从后端获取并展示服务列表。
    *   **更新**: 编辑已存在的服务配置。
    *   **状态切换**: 快速启用或禁用某个服务，并有安全确认提示。
*   **密钥管理 (CRUD)**:
    *   查看指定服务的服务端脱敏密钥列表。
    *   **添加**新的API Key，或批量导入密钥。
    *   **更新**密钥的启用/禁用状态。
    *   **删除**指定的API Key，并有安全确认提示。
    *   输入管理员密码确认后**导出**启用中的密钥。
*   **状态监控**: 概览、流量图表与 SSE 实时日志，支持按服务或全局清除冷却中的密钥。
*   **一键复制**: 快速复制每个代理服务的调用地址到剪贴板。
*   **多语言支持**: 支持中英文无缝切换。

## 项目结构

前端代码位于`frontend/`目录下，其核心源代码结构如下：

```
frontend/
└── src/
    ├── api/          # 共享 fetch API 客户端与 SSE 流客户端。
    ├── components/   # 可复用 UI 组件（AppModal、AppFeedback、KeyManager、ModelList、OAuthAccounts、LangSwitcher）。
    ├── locales/      # 国际化语言包（en.json、zh-CN.json）。
    ├── router/       # Vue Router 配置，包括路由表和导航守卫。
    ├── ui/           # Toast、确认/输入对话框及滚动锁定辅助。
    ├── views/        # 页面级组件（Login.vue、Dashboard.vue、Layout.vue、Status.vue）。
    ├── App.vue       # Vue 应用根组件。
    ├── style.css     # 设计变量、深色/浅色主题与共享组件样式。
    ├── theme.js      # 深色/浅色主题持久化与即时切换。
    ├── i18n.js       # 轻量响应式 i18n 加载器。
    └── main.js       # 应用入口，初始化 Vue、主题、i18n 和路由。
```

## 开发与部署

前端使用 **pnpm v9**（v10 会破坏 esbuild/vue-demi 的 postinstall），与 CI 和根生产镜像保持一致。

### 本地开发

在 `frontend/` 目录运行：

```bash
pnpm install
pnpm run dev
```

Vite 会在 `http://localhost:5173` 启动，并将 `/admin`、`/llm`、`/api` 代理到 `$VITE_API_TARGET_URL`（默认 `http://localhost:8000`）。

也可以在项目根目录运行 `docker-compose up --build`；根 `docker-compose.yml` 使用 `frontend/Dockerfile` 的 `development` 阶段。

### 生产环境部署

生产环境使用仓库根目录 `Dockerfile` 构建的**单一镜像**：Go 后端与已构建的前端（`frontend/dist` 复制到 `./static`）一起运行，由 Go 提供 SPA 静态文件。生产上线请遵循 `DEPLOYMENT.md`。

`frontend/Dockerfile` 用于独立/分离部署。其 `production` 阶段通过 `pnpm run build` 构建应用，并使用 `nginx:alpine` 与 `frontend/nginx.conf` 提供服务（代理 `/admin` 及 SSE 流）。仓库中不存在 `docker-compose.prod.yml`。

## Dockerfile 解析

`frontend/Dockerfile` 采用**多阶段构建**策略，兼顾开发便利性与生产镜像轻量化。

*   **`base` & `dependencies` 阶段**: 基础 Node 镜像、安装 pnpm v9，并通过 frozen lockfile 安装依赖。
*   **`development` 阶段**: 运行 `pnpm run dev` 用于本地开发（`docker-compose.yml` 选用该阶段）。
*   **`builder` 阶段**: 执行 `pnpm run build`，在 `/app/dist` 生成静态文件。
*   **`production` 阶段**: 仅将构建产物与 `nginx.conf` 复制到 `nginx:alpine`，不包含 Node.js、npm 或源代码。
