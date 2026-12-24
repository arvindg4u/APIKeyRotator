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

本项目已完全容器化，无论是开发还是生产部署，都通过 Docker 和 Docker Compose 进行管理，无需在本地安装 Node.js 环境。

### 启动开发环境

请参考**项目根目录**下的 `README.md` 或 `backend/README.md` 中关于本地开发的说明。核心步骤如下：

1.  在项目根目录创建并配置好 `.env` 文件。
2.  在项目根目录运行 `docker-compose up --build`。

Docker Compose 会自动完成所有工作，包括：
*   构建前端开发镜像 (`target: development`)。
*   安装所有 npm 依赖。
*   启动 Vite 开发服务器。

启动后，你可以通过 `http://localhost:5173` 访问前端应用。由于源码被挂载到容器中，任何对 `frontend/src` 目录下的文件修改都会触发**热重载**。

### 生产环境部署

生产环境的部署同样由 Docker Compose (`docker-compose.prod.yml`) 管理。

当执行 `docker-compose -f docker-compose.prod.yml up --build` 时，Docker 会执行 `frontend/Dockerfile` 中的生产构建流程：
1.  **构建阶段 (`builder`)**: 在一个临时的容器中，执行 `npm run build`，生成优化的静态文件到 `/app/dist` 目录。
2.  **生产阶段 (`production`)**:
    *   使用一个非常轻量的 `nginx:alpine` 镜像作为最终镜像。
    *   将上一个阶段生成的 `/app/dist` 目录下的所有静态文件，复制到 Nginx 的网站根目录 `/usr/share/nginx/html`。
    *   将项目中的 `nginx.conf` 配置文件复制到容器中，用于处理 API 反向代理和 Vue Router 的 history 模式。

最终，一个只包含 Nginx 和静态文件的、高度优化的镜像被创建并运行，提供了高性能和高安全性的前端服务。

## Dockerfile 解析

`frontend/Dockerfile` 采用了**多阶段构建 (Multi-stage builds)** 策略，这是一个最佳实践，可以同时保证开发时的便利性和生产镜像的轻量化。

*   **`base` & `dependencies` 阶段**: 基础环境和依赖安装。这一层被后续多个阶段共享，可以有效利用 Docker 的层缓存。
*   **`development` 阶段**: 用于本地开发。它直接使用 `dependencies` 阶段的结果，并运行 `npm run dev` 启动 Vite 服务器。`docker-compose.yml` 会选用这个阶段。
*   **`builder` 阶段**: 专门用于执行 `npm run build`，生成生产环境的静态文件。
*   **`production` 阶段**: 最终的生产镜像。它只从 `builder` 阶段拷贝构建产物，完全不包含 Node.js、npm 或源代码，因此镜像体积非常小。`docker-compose.prod.yml` 会选用这个阶段。
