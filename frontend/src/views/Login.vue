<template>
  <div class="login-screen">
    <div class="login-top-actions">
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
    </div>

    <main class="login-card">
      <div class="login-brand">
        <img class="login-logo" src="/favicon.svg" :alt="$t('layout.title')" width="56" height="56" />
        <div class="eyebrow"><ShieldCheck :size="13" /> {{ $t('login.secureAdmin') }}</div>
        <h1 class="login-title">{{ $t('login.title') }}</h1>
        <p class="login-subtitle">{{ $t('login.subtitle') }}</p>
      </div>

      <form class="login-form" novalidate @submit.prevent="handleLogin">
        <div class="login-field" :class="{ invalid: errors.username }">
          <label class="field-label" for="login-username">{{ $t('login.usernamePlaceholder') }}</label>
          <div class="login-input-wrap">
            <User :size="16" />
            <input
              id="login-username"
              v-model.trim="loginForm.username"
              class="login-input"
              type="text"
              name="username"
              autocomplete="username"
              :placeholder="$t('login.usernamePlaceholder')"
              :aria-invalid="errors.username ? 'true' : undefined"
              aria-describedby="login-username-error"
              @input="errors.username = ''"
              @blur="validateField('username')"
            />
          </div>
          <p v-if="errors.username" id="login-username-error" class="field-error" role="alert">{{ errors.username }}</p>
        </div>

        <div class="login-field" :class="{ invalid: errors.password }">
          <label class="field-label" for="login-password">{{ $t('login.passwordPlaceholder') }}</label>
          <div class="login-input-wrap">
            <Lock :size="16" />
            <input
              id="login-password"
              v-model="loginForm.password"
              class="login-input has-toggle"
              :type="showPassword ? 'text' : 'password'"
              name="password"
              autocomplete="current-password"
              :placeholder="$t('login.passwordPlaceholder')"
              :aria-invalid="errors.password ? 'true' : undefined"
              aria-describedby="login-password-error"
              @input="errors.password = ''"
              @blur="validateField('password')"
            />
            <button
              class="password-toggle"
              type="button"
              :aria-label="showPassword ? $t('common.hidePassword') : $t('common.showPassword')"
              :title="showPassword ? $t('common.hidePassword') : $t('common.showPassword')"
              @click="showPassword = !showPassword"
            >
              <EyeOff v-if="showPassword" :size="16" />
              <Eye v-else :size="16" />
            </button>
          </div>
          <p v-if="errors.password" id="login-password-error" class="field-error" role="alert">{{ errors.password }}</p>
        </div>

        <button class="btn btn-primary login-submit" type="submit" :disabled="loading">
          <LoaderCircle v-if="loading" class="spin" :size="17" />
          <span>{{ loading ? $t('login.signingIn') : $t('login.loginButton') }}</span>
          <ArrowRight v-if="!loading" :size="17" />
        </button>
      </form>

      <div class="login-footer">
        <span class="badge cyan"><KeyRound :size="12" /> {{ $t('login.rotatingKeyPools') }}</span>
        <span class="badge"><span class="dot" style="background: var(--success)"></span> {{ $t('login.runtimeBadge') }}</span>
      </div>
    </main>
  </div>
</template>

<script setup>
import { reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight, Eye, EyeOff, KeyRound, LoaderCircle, Lock, Moon, ShieldCheck, Sun, User } from '@lucide/vue'
import { login } from '../api'
import { toast } from '../ui/feedback'
import { t } from '../i18n'
import { useTheme } from '../theme'
import LangSwitcher from '../components/LangSwitcher.vue'

const router = useRouter()
const { theme, toggleTheme } = useTheme()
const loading = ref(false)
const showPassword = ref(false)

const loginForm = reactive({
  username: '',
  password: '',
})

const errors = reactive({
  username: '',
  password: '',
})

function validateField(field) {
  if (field === 'username') {
    errors.username = loginForm.username.trim() ? '' : t('login.usernameRequired')
    return !errors.username
  }
  errors.password = loginForm.password ? '' : t('login.passwordRequired')
  return !errors.password
}

function validateForm() {
  const usernameValid = validateField('username')
  const passwordValid = validateField('password')
  return usernameValid && passwordValid
}

const handleLogin = async () => {
  if (loading.value) return
  if (!validateForm()) return
  loading.value = true
  try {
    const response = await login(loginForm.username, loginForm.password)
    if (!response.data?.success) {
      toast.error(t('login.loginFailed'))
      return
    }
    const token = typeof response.data.token === 'string' ? response.data.token.trim() : ''
    if (!token) {
      toast.error(t('login.tokenMissing'))
      return
    }
    localStorage.setItem('authToken', token)
    toast.success(t('login.loginSuccess'))
    router.push({ name: 'Dashboard' })
  } catch (error) {
    toast.error(t('login.loginFailed'))
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-screen {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  min-height: 100dvh;
  padding: 72px calc(20px + env(safe-area-inset-right, 0px)) calc(40px + env(safe-area-inset-bottom, 0px))
    calc(20px + env(safe-area-inset-left, 0px));
  overflow: hidden;
}
.login-top-actions {
  position: fixed;
  top: calc(18px + env(safe-area-inset-top, 0px));
  right: calc(18px + env(safe-area-inset-right, 0px));
  display: flex;
  align-items: center;
  gap: 8px;
}
.login-card {
  width: 100%;
  max-width: 420px;
  padding: 32px;
  border: 1px solid var(--border);
  border-radius: 24px;
  background: var(--bg-panel);
  box-shadow: var(--shadow-pop);
  animation: login-in 0.24s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}
@keyframes login-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.99);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.login-brand {
  margin-bottom: 26px;
}
.login-logo {
  display: block;
  width: 56px;
  height: 56px;
  margin-bottom: 20px;
  border-radius: 15px;
  box-shadow: 0 18px 36px -16px rgba(91, 108, 245, 0.7);
}
.login-title {
  margin: 0;
  font-size: 25px;
  line-height: 1.15;
  letter-spacing: -0.035em;
  font-weight: 720;
}
.login-subtitle {
  margin: 9px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.55;
}
.login-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.login-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.login-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.login-input-wrap > svg {
  position: absolute;
  left: 13px;
  color: var(--text-muted);
  pointer-events: none;
}
.login-input {
  width: 100%;
  min-height: 46px;
  padding: 0 13px 0 38px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-input);
  color: var(--text);
  font-size: 13.5px;
  outline: none;
}
.login-input.has-toggle {
  padding-right: 42px;
}
.login-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-soft);
}
.login-input::placeholder {
  color: var(--text-muted);
}
.login-field.invalid .login-input {
  border-color: var(--danger);
}
.password-toggle {
  position: absolute;
  right: 6px;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.password-toggle:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.login-submit {
  width: 100%;
  min-height: 46px;
  margin-top: 6px;
  font-size: 13.5px;
}
.login-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 24px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
}
@media (max-width: 480px) {
  .login-screen {
    align-items: flex-start;
    padding-top: max(9vh, calc(20px + env(safe-area-inset-top, 0px)));
  }
  .login-card {
    padding: 24px 20px;
  }
}

@media (max-width: 360px) {
  .login-screen {
    padding-left: calc(12px + env(safe-area-inset-left, 0px));
    padding-right: calc(12px + env(safe-area-inset-right, 0px));
  }
  .login-card {
    padding: 22px 16px;
  }
  .login-title {
    font-size: 23px;
  }
}

@media (max-height: 560px) and (orientation: landscape) {
  .login-screen {
    align-items: flex-start;
    padding: 18px calc(20px + env(safe-area-inset-right, 0px)) 24px calc(20px + env(safe-area-inset-left, 0px));
  }
  .login-card {
    max-width: 620px;
    padding: 20px 24px;
  }
  .login-brand {
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: 14px;
    align-items: center;
    margin-bottom: 14px;
  }
  .login-logo {
    width: 44px;
    height: 44px;
    margin-bottom: 0;
    grid-row: 1 / span 3;
    border-radius: 12px;
  }
  .login-brand .eyebrow {
    margin-bottom: 2px;
  }
  .login-title {
    font-size: 21px;
  }
  .login-subtitle {
    margin-top: 3px;
  }
  .login-form {
    gap: 10px;
  }
  .login-submit {
    margin-top: 0;
  }
  .login-footer {
    margin-top: 14px;
    padding-top: 12px;
  }
}
</style>
