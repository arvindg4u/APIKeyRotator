<template>
  <AppModal
    :model-value="modelValue"
    width="800px"
    :aria-label="$t('oauth.title')"
    :close-on-backdrop="false"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="dialog-heading">
        <div class="dialog-heading-icon"><ShieldCheck :size="17" /></div>
        <div>
          <div class="dialog-heading-title">{{ $t('oauth.title') }}</div>
          <div class="dialog-heading-sub">{{ config.name }}</div>
        </div>
      </div>
    </template>

    <div class="oauth-toolbar">
      <button class="btn btn-primary" type="button" :disabled="starting" @click="connectAccount">
        <LoaderCircle v-if="starting" class="spin" :size="15" />
        <Link2 v-else :size="15" />
        <span>{{ $t('oauth.connect') }}</span>
      </button>
      <button class="btn btn-ghost" type="button" :disabled="pasting" @click="pasteCallback">
        <LoaderCircle v-if="pasting" class="spin" :size="15" />
        <ClipboardPaste v-else :size="15" />
        <span>{{ $t('oauth.pasteCallback') }}</span>
      </button>
      <button class="btn btn-ghost" type="button" :disabled="loading" @click="load">
        <RefreshCw :size="15" :class="{ spin: loading }" />
        <span>{{ $t('oauth.refresh') }}</span>
      </button>
    </div>

    <div v-if="loading && credentials.length === 0" class="oauth-list" aria-busy="true">
      <div v-for="n in 3" :key="n" class="skeleton-row">
        <div class="skeleton line wide"></div>
        <div class="skeleton line short"></div>
      </div>
    </div>
    <div v-else-if="credentials.length === 0" class="empty-state">
      <div class="empty-icon"><ShieldCheck :size="20" /></div>
      <div class="empty-title">{{ $t('oauth.emptyTitle') }}</div>
      <div class="empty-hint">{{ $t('oauth.emptyHint') }}</div>
    </div>
    <div v-else class="oauth-list">
      <div class="oauth-row oauth-row-head" aria-hidden="true">
        <div>{{ $t('oauth.columns.label') }}</div>
        <div>{{ $t('oauth.columns.account') }}</div>
        <div>{{ $t('oauth.columns.status') }}</div>
        <div>{{ $t('oauth.columns.expires') }}</div>
        <div>{{ $t('oauth.columns.error') }}</div>
        <div class="align-right">{{ $t('oauth.columns.actions') }}</div>
      </div>
      <div v-for="row in credentials" :key="row.id" class="oauth-row">
        <div class="oauth-label">
          <div class="oauth-label-icon"><ShieldCheck :size="15" /></div>
          <span>{{ row.label || $t('oauth.unnamedAccount') }}</span>
        </div>
        <div class="mono oauth-account">{{ row.account_id || '—' }}</div>
        <div><span class="badge" :class="statusClass(row.status)"><span class="dot"></span>{{ row.status }}</span></div>
        <div class="oauth-expires">{{ formatExpires(row.expires_in) }}</div>
        <div class="oauth-error" :title="row.last_error || ''">{{ row.last_error || '—' }}</div>
        <div class="oauth-actions">
          <button
            class="icon-btn danger"
            type="button"
            :aria-label="$t('oauth.remove')"
            :title="$t('oauth.remove')"
            @click="removeCredential(row)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <button class="btn btn-ghost" type="button" @click="$emit('update:modelValue', false)">{{ $t('common.close') }}</button>
      </div>
    </template>
  </AppModal>
</template>

<script setup>
import { ref, watch } from 'vue'
import { ClipboardPaste, Link2, LoaderCircle, RefreshCw, ShieldCheck, Trash2 } from '@lucide/vue'
import { t } from '../i18n'
import { toast, confirmDialog, promptDialog, toastApiError } from '../ui/feedback'
import { getOAuthCredentials, startElevenLabsOAuth, completeElevenLabsOAuth, deleteOAuthCredential } from '../api'
import AppModal from './AppModal.vue'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  config: { type: Object, required: true },
})
defineEmits(['update:modelValue'])

const loading = ref(false)
const starting = ref(false)
const pasting = ref(false)
const credentials = ref([])

const load = async () => {
  loading.value = true
  try {
    const response = await getOAuthCredentials(props.config.slug)
    credentials.value = response.data.credentials || []
  } catch (error) {
    toastApiError(error, t('oauth.loadFailed'))
  } finally {
    loading.value = false
  }
}

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) load()
  },
  { immediate: true },
)

const connectAccount = async () => {
  const value = await promptDialog({
    title: t('oauth.connect'),
    message: t('oauth.labelPrompt'),
    confirmText: t('common.confirm'),
    cancelText: t('common.cancel'),
    placeholder: t('oauth.labelPlaceholder'),
    validator: (v) => !!(v && v.trim()) || t('oauth.labelRequired'),
  })
  if (value === null) return
  starting.value = true
  try {
    const response = await startElevenLabsOAuth(props.config.slug, value.trim())
    if (response.data.authorization_url) window.location.assign(response.data.authorization_url)
  } catch (error) {
    toastApiError(error, t('oauth.startFailed'))
  } finally {
    starting.value = false
  }
}

const pasteCallback = async () => {
  const value = await promptDialog({
    title: t('oauth.pasteCallback'),
    message: t('oauth.pastePrompt'),
    confirmText: t('common.confirm'),
    cancelText: t('common.cancel'),
    placeholder: 'https://…/oauth/elevenlabs/callback?code=...&state=...',
    validator: (v) => !!(v && v.trim()) || t('oauth.pasteRequired'),
  })
  if (value === null) return
  pasting.value = true
  try {
    const response = await completeElevenLabsOAuth(value.trim())
    toast.success(t('oauth.completeSuccess', { label: response.data.label || '' }))
    await load()
  } catch (error) {
    toastApiError(error, t('oauth.completeFailed'))
  } finally {
    pasting.value = false
  }
}

const removeCredential = async (row) => {
  const ok = await confirmDialog({
    title: t('oauth.remove'),
    message: t('oauth.removeConfirm', { label: row.label || row.account_id || row.id }),
    confirmText: t('common.confirm'),
    cancelText: t('common.cancel'),
    danger: true,
  })
  if (!ok) return
  try {
    await deleteOAuthCredential(row.id, props.config.id)
    toast.success(t('oauth.removeSuccess'))
    await load()
  } catch (error) {
    toastApiError(error, t('oauth.removeFailed'))
  }
}

const statusClass = (status) => {
  if (status === 'active') return 'success'
  if (status === 'needs_reauth') return 'danger'
  if (status === 'cooldown') return 'warning'
  return ''
}

const formatExpires = (seconds) => {
  if (seconds === null || seconds === undefined) return '—'
  if (seconds <= 0) return t('oauth.expired')
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
</script>

<style scoped>
.dialog-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}
.dialog-heading-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
  background: var(--accent-soft);
  color: var(--accent-text);
}
.dialog-heading-title {
  font-size: 16px;
  font-weight: 680;
  letter-spacing: -0.02em;
}
.dialog-heading-sub {
  margin-top: 2px;
  color: var(--text-muted);
  font-size: 12px;
}
.oauth-toolbar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.oauth-list {
  max-height: 460px;
  overflow-y: auto;
  margin: 0 -24px;
  padding: 0 24px;
}
.oauth-row {
  display: grid;
  grid-template-columns: minmax(140px, 1.2fr) minmax(120px, 1.2fr) 110px 70px minmax(100px, 1fr) 44px;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  padding: 8px;
  border-bottom: 1px solid var(--border);
  border-radius: 9px;
  font-size: 12px;
}
.oauth-row:last-child {
  border-bottom: 0;
}
.oauth-row:not(.oauth-row-head) {
  content-visibility: auto;
  contain-intrinsic-size: auto 60px;
}
.oauth-row:not(.oauth-row-head):hover {
  background: var(--bg-hover);
}
.oauth-row-head {
  min-height: 34px;
  padding-top: 0;
  padding-bottom: 0;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.085em;
  text-transform: uppercase;
}
.oauth-label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-weight: 620;
}
.oauth-label span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.oauth-label-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: 8px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}
.oauth-account {
  color: var(--text-secondary);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.oauth-expires {
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.oauth-error {
  color: var(--text-muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.oauth-actions {
  display: flex;
  justify-content: flex-end;
}
.align-right {
  text-align: right;
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
}
@media (max-width: 768px) {
  .oauth-list {
    max-height: none;
    overflow-y: visible;
    margin: 0 -18px;
    padding: 0 18px;
  }
}

@media (max-width: 760px) {
  .oauth-row-head {
    display: none;
  }
  .oauth-row {
    grid-template-columns: 1fr auto;
    gap: 6px 10px;
    padding: 12px 6px;
    contain-intrinsic-size: auto 140px;
  }
  .oauth-label {
    grid-column: 1 / -1;
  }
  .oauth-account {
    grid-column: 1 / -1;
  }
  .oauth-actions {
    grid-column: 2;
    grid-row: 2;
  }
  .oauth-error {
    grid-column: 1 / -1;
    white-space: normal;
  }
  .oauth-expires {
    grid-column: 1;
  }
}

@media (max-width: 420px) {
  .oauth-list {
    margin: 0 -16px;
    padding: 0 16px;
  }
}
</style>
