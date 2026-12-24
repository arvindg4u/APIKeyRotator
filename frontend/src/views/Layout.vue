<template>
  <div class="app-shell">
    <a class="skip-link" href="#main-content">{{ $t('layout.skipToContent') }}</a>

    <div v-if="mobileNavOpen" class="sidebar-backdrop" @click="mobileNavOpen = false" aria-hidden="true"></div>

    <aside class="sidebar" :class="{ open: mobileNavOpen }" :aria-label="$t('layout.primaryNavigation')">
      <div class="brand">
        <img class="brand-logo" src="/favicon.svg" alt="" width="36" height="36" />
        <div class="brand-text">
          <div class="brand-name">{{ $t('layout.brandName') }}</div>
          <div class="brand-meta">{{ $t('layout.brandMeta') }}</div>
        </div>
        <button class="icon-btn mobile-close" type="button" :aria-label="$t('layout.closeNavigation')" @click="mobileNavOpen = false">
          <X :size="18" />
        </button>
      </div>

      <nav class="nav">
        <div class="nav-label">{{ $t('layout.workspace') }}</div>
        <router-link
          to="/"
          class="nav-item"
          active-class="active"
          :exact-active-class="'active'"
          @click="mobileNavOpen = false"
        >
          <LayoutDashboard :size="18" />
          <span>{{ $t('layout.services') }}</span>
        </router-link>
        <router-link to="/status" class="nav-item" active-class="active" @click="mobileNavOpen = false">
          <Activity :size="18" />
          <span>{{ $t('layout.systemStatus') }}</span>
        </router-link>
      </nav>

      <div class="sidebar-footer">
        <div class="sidebar-status">
          <span class="pulse-dot" aria-hidden="true"></span>
          <div>
            <div class="sidebar-status-title">{{ $t('layout.runtimeName') }}</div>
            <div class="sidebar-status-meta">{{ $t('layout.runtimeMeta') }}</div>
          </div>
        </div>
        <button class="sidebar-logout" type="button" @click="handleLogout">
          <LogOut :size="16" />
          <span>{{ $t('layout.logout') }}</span>
        </button>
      </div>
    </aside>

    <div class="main-shell">
      <header class="topbar">
        <div class="topbar-left">
          <button class="icon-btn menu-btn" type="button" :aria-label="$t('layout.openNavigation')" @click="mobileNavOpen = true">
            <Menu :size="20" />
          </button>
          <div class="topbar-title">{{ pageTitle }}</div>
        </div>
        <div class="topbar-right">
          <LangSwitcher />
          <button
            class="icon-btn"
            type="button"
            :aria-label="theme === 'dark' ? $t('common.switchToLight') : $t('common.switchToDark')"
            :title="theme === 'dark' ? $t('common.switchToLight') : $t('common.switchToDark')"
            @click="toggleTheme"
          >
            <Sun v-if="theme === 'dark'" :size="18" />
            <Moon v-else :size="18" />
          </button>
          <button class="icon-btn logout-desktop" type="button" :aria-label="$t('layout.logout')" :title="$t('layout.logout')" @click="handleLogout">
            <LogOut :size="18" />
          </button>
        </div>
      </header>

      <main id="main-content" class="main-content" tabindex="-1">
        <router-view />
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Activity, LayoutDashboard, LogOut, Menu, Moon, Sun, X } from '@lucide/vue'
import { useTheme } from '../theme'
import { t } from '../i18n'
import LangSwitcher from '../components/LangSwitcher.vue'

const route = useRoute()
const router = useRouter()
const { theme, toggleTheme } = useTheme()
const mobileNavOpen = ref(false)

const pageTitle = computed(() => {
  if (route.name === 'Status') return t('layout.systemStatus')
  return t('layout.services')
})

watch(
  () => route.fullPath,
  () => {
    mobileNavOpen.value = false
  },
)

const handleLogout = () => {
  localStorage.removeItem('authToken')
  router.push({ name: 'Login' })
}
</script>

<style scoped>
.app-shell {
  display: flex;
  min-height: 100vh;
  min-height: 100dvh;
}

.sidebar {
  position: fixed;
  inset: 0 auto 0 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  width: min(244px, 86vw);
  padding: calc(22px + env(safe-area-inset-top, 0px)) 14px calc(16px + env(safe-area-inset-bottom, 0px))
    calc(14px + env(safe-area-inset-left, 0px));
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
}

.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 2px 8px 22px;
}
.brand-logo {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  box-shadow: 0 10px 24px -12px rgba(91, 108, 245, 0.65);
}
.brand-text {
  min-width: 0;
  flex: 1;
}
.brand-name {
  color: var(--text);
  font-size: 14px;
  font-weight: 720;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.brand-meta {
  margin-top: 2px;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.mobile-close {
  display: none;
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.nav-label {
  padding: 0 10px 8px;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 0 11px;
  border-radius: 10px;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
}
.nav-item svg {
  opacity: 0.8;
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.nav-item.active {
  background: var(--bg-active);
  color: var(--text);
}
.nav-item.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent-bright);
  box-shadow: 0 0 14px var(--accent-bright);
}
.nav-item.active svg {
  color: var(--accent-bright);
  opacity: 1;
}

.sidebar-footer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.sidebar-status {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-hover);
}
.pulse-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: var(--success);
  box-shadow: 0 0 0 4px var(--success-soft);
}
.sidebar-status-title {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--text);
}
.sidebar-status-meta {
  margin-top: 1px;
  font-size: 10.5px;
  color: var(--text-muted);
}
.sidebar-logout {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 38px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 620;
  cursor: pointer;
}
.sidebar-logout:hover {
  background: var(--danger-soft);
  border-color: color-mix(in srgb, var(--danger) 30%, transparent);
  color: var(--danger);
}

.main-shell {
  flex: 1;
  min-width: 0;
  margin-left: 244px;
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  min-height: 100dvh;
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: calc(58px + env(safe-area-inset-top, 0px));
  padding: env(safe-area-inset-top, 0px) 28px 0;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
}
.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.topbar-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-secondary);
  letter-spacing: 0.01em;
}
.menu-btn {
  display: none;
}
.main-content {
  flex: 1;
  min-width: 0;
}
.sidebar-backdrop {
  display: none;
}

@media (max-width: 1180px) {
  .sidebar {
    transform: translateX(-104%);
    transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
    box-shadow: 24px 0 60px rgba(0, 0, 0, 0.45);
  }
  .sidebar.open {
    transform: translateX(0);
  }
  .mobile-close {
    display: inline-flex;
  }
  .sidebar-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 55;
    background: rgba(0, 0, 0, 0.62);
  }
  .main-shell {
    margin-left: 0;
  }
  .topbar {
    padding: env(safe-area-inset-top, 0px) calc(16px + env(safe-area-inset-right, 0px)) 0
      calc(16px + env(safe-area-inset-left, 0px));
  }
  .main-content {
    padding-left: env(safe-area-inset-left, 0px);
    padding-right: env(safe-area-inset-right, 0px);
  }
  .menu-btn {
    display: inline-flex;
  }
  .logout-desktop {
    display: none;
  }
}
</style>
