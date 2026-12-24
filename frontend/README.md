# API Key Rotator - Frontend Admin Interface

[English](README.md) | [中文简体](README_CN.md)

This is the frontend admin panel developed for the **API Key Rotator** project. It provides a clean and intuitive user interface for configuring all proxy services and managing keys.

<img width="2334" height="591" alt="frontend_en" src="https://github.com/user-attachments/assets/dcfd9580-60ea-475a-abd6-ccc07944a229" />

## Tech Stack

*   **Framework**: [Vue 3](https://vuejs.org/) (using Composition API and `<script setup>`)
*   **Build Tool**: [Vite](https://vitejs.dev/)
*   **Icons**: [Lucide Vue](https://lucide.dev/guide/packages/lucide-vue-next) (`@lucide/vue`)
*   **Routing**: [Vue Router 4](https://router.vuejs.org/)
*   **HTTP Requests**: Native `fetch` with a small shared API wrapper
*   **Internationalization (i18n)**: Lightweight reactive loader (`en` / `zh-CN`) with no runtime framework

## Feature List

*   **User Authentication**: Login and logout functionality based on the `.env` configuration.
*   **Modern Responsive UI**: Dark/light theme toggle with persisted preference, redesigned sidebar and top bar, skeleton loading, adaptive tables/cards for desktop, tablet, and mobile.
*   **Dashboard**: Summary statistics, live search, type filters, copy URL, edit, delete, models and OAuth account actions for all configured proxy services.
*   **Service Configuration CRUD**:
    *   **Create**: Create new Generic API, LLM API, or Search API services through a dynamic form.
    *   **Read**: Fetch and display the list of services from the backend in real-time.
    *   **Update**: Edit existing service configurations.
    *   **Status Toggle**: Quickly enable or disable a service with a security confirmation prompt.
*   **Key Management (CRUD)**:
    *   **View** server-masked keys for a specific service.
    *   **Add** a new API Key, or batch-import keys.
    *   **Update** the enabled/disabled status of a key.
    *   **Delete** a specific API Key with a security confirmation prompt.
    *   **Export** active keys after confirming the admin password.
*   **Status Monitoring**: Overview, traffic chart and live SSE logs with per-service and global buttons to clear cooling keys.
*   **One-Click Copy**: Quickly copy the invocation address of each proxy service to the clipboard.
*   **Multi-language Support**: Supports seamless switching between Chinese and English.

## Project Structure

The frontend code is located in the `frontend/` directory. Its core source code structure is as follows:

```
frontend/
└── src/
    ├── api/          # Shared fetch API client and SSE stream client.
    ├── components/   # Reusable UI components (AppModal, AppFeedback, KeyManager, ModelList, OAuthAccounts, LangSwitcher).
    ├── locales/      # Language files for internationalization (en.json, zh-CN.json).
    ├── router/       # Vue Router configuration, including the routing table and navigation guards.
    ├── ui/           # Toast, confirm/prompt dialogs and scroll locking helpers.
    ├── views/        # Page-level components (Login.vue, Dashboard.vue, Layout.vue, Status.vue).
    ├── App.vue       # The root component of the Vue application.
    ├── style.css     # Design tokens, dark/light themes and shared component styles.
    ├── theme.js      # Dark/light theme persistence and instant switching.
    ├── i18n.js       # Lightweight reactive i18n loader.
    └── main.js       # The application's entry point for initializing Vue, theme, i18n, and the router.
```

## Development and Deployment

The frontend uses **pnpm v9** (v10 breaks esbuild/vue-demi postinstall), matching CI and the root production image.

### Local Development

Run from `frontend/`:

```bash
pnpm install
pnpm run dev
```

Vite serves the app at `http://localhost:5173` and proxies `/admin`, `/llm`, and `/api` to `$VITE_API_TARGET_URL` (default `http://localhost:8000`).

You can also run the root development stack with `docker-compose up --build`; the root `docker-compose.yml` uses the `development` target of `frontend/Dockerfile`.

### Production Deployment

Production uses **one image** built from the repository root `Dockerfile`: the Go backend and the built frontend (`frontend/dist` copied to `./static`) run together, and Go serves the SPA. Follow `DEPLOYMENT.md` for production cutovers.

`frontend/Dockerfile` is available for standalone/split deployments. Its `production` target builds the app with `pnpm run build` and serves it with `nginx:alpine` using `frontend/nginx.conf` (which proxies `/admin` including the SSE stream). There is no `docker-compose.prod.yml` in this repository.

## Dockerfile Explained

The `frontend/Dockerfile` uses a **multi-stage build** strategy for development convenience and a lightweight production image.

*   **`base` & `dependencies` Stages**: Base Node image plus pnpm v9 and a frozen-lockfile install.
*   **`development` Stage**: Runs `pnpm run dev` for local development (`docker-compose.yml` selects this stage).
*   **`builder` Stage**: Runs `pnpm run build` to generate static files in `/app/dist`.
*   **`production` Stage**: Copies only the build artifacts and `nginx.conf` into `nginx:alpine`, with no Node.js, npm, or source code.
