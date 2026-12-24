<template>
  <AppModal
    v-model="visible"
    width="680px"
    :aria-label="t('models.title', { name: configName })"
    :close-on-backdrop="false"
    @closed="handleClose"
  >
    <template #header>
      <div class="dialog-heading">
        <div class="dialog-heading-icon"><Boxes :size="17" /></div>
        <div>
          <div class="dialog-heading-title">{{ t('models.title', { name: configName }) }}</div>
          <div class="dialog-heading-sub">{{ t('models.availableCount', { count: models.length }) }}</div>
        </div>
      </div>
    </template>

    <div class="models-body">
      <div v-if="loading" class="model-list" aria-busy="true">
        <div v-for="n in 5" :key="n" class="skeleton-row model-skeleton">
          <div class="skeleton line wide"></div>
          <div class="skeleton line short"></div>
        </div>
      </div>

      <div v-else-if="error" class="error-panel" role="alert">
        <AlertTriangle :size="18" />
        <div>
          <div class="error-title">{{ error }}</div>
          <button class="btn btn-ghost btn-compact" type="button" @click="fetchModels">
            <RefreshCw :size="14" /> {{ t('models.tryAgain') }}
          </button>
        </div>
      </div>

      <template v-else>
        <div v-if="models.length > 0" class="models-controls">
          <div class="search-box models-search">
            <Search :size="15" />
            <input
              v-model="searchQuery"
              type="search"
              :placeholder="t('models.searchPlaceholder')"
              :aria-label="t('models.searchPlaceholder')"
            />
          </div>
          <span class="models-hint">{{ t('models.clickHint') }}</span>
        </div>

        <div v-if="filteredModels.length === 0" class="empty-state">
          <div class="empty-icon"><Boxes :size="20" /></div>
          <div class="empty-title">{{ models.length === 0 ? t('models.empty') : t('models.noMatches') }}</div>
          <div class="empty-hint">{{ models.length === 0 ? t('models.emptyHint') : t('models.noMatchesHint') }}</div>
        </div>
        <div v-else class="model-list">
          <div class="model-row model-row-head" aria-hidden="true">
            <div>{{ t('models.table.model') }}</div>
            <div>{{ t('models.table.contextWindow') }}</div>
            <div class="align-right">{{ t('models.table.actions') }}</div>
          </div>
          <div v-for="model in filteredModels" :key="model.id" class="model-row">
            <div class="model-main">
              <span class="model-id mono">{{ model.id }}</span>
              <span v-if="model.name && model.name !== model.id" class="model-name">{{ model.name }}</span>
            </div>
            <div class="model-context">{{ model.contextLabel }}</div>
            <div class="model-actions">
              <button class="btn btn-ghost btn-compact" type="button" @click="handleCopy(model)">
                <Check v-if="copiedId === model.copyId" :size="14" />
                <Copy v-else :size="14" />
                <span>{{ copiedId === model.copyId ? t('models.copied') : t('models.copy') }}</span>
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <button class="btn btn-ghost" type="button" @click="visible = false">{{ t('models.close') }}</button>
      </div>
    </template>
  </AppModal>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { AlertTriangle, Boxes, Check, Copy, RefreshCw, Search } from '@lucide/vue'
import { getModelsForConfig } from '../api'
import { toast } from '../ui/feedback'
import { t } from '../i18n'
import AppModal from './AppModal.vue'


const props = defineProps({
  modelValue: Boolean,
  configId: Number,
  configName: String,
})

const emit = defineEmits(['update:modelValue'])

const visible = ref(props.modelValue)
const models = ref([])
const loading = ref(false)
const error = ref('')
const searchQuery = ref('')
const copiedId = ref('')

const formatContextWindow = (value) => {
  if (value === null || value === undefined || value === '') return '—'
  return Number(value).toLocaleString()
}

const filteredModels = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return models.value
  return models.value.filter((model) => {
    return (model.id || '').toLowerCase().includes(query) || (model.name || '').toLowerCase().includes(query)
  })
})

const fetchModels = async () => {
  if (!props.configId || props.configId <= 0) {
    models.value = []
    return
  }
  loading.value = true
  error.value = ''
  searchQuery.value = ''
  try {
    const response = await getModelsForConfig(props.configId)
    const list = Array.isArray(response.data) ? response.data : []
    models.value = list.map((model) => ({
      ...model,
      copyId: model.id || model.name || '',
      contextLabel: formatContextWindow(model.context_window),
    }))
  } catch {
    error.value = t('models.loadFailed')
    models.value = []
  } finally {
    loading.value = false
  }
}

const handleCopy = (row) => {
  const text = row && row.copyId
  if (!text) return
  copyText(text)
}

const copyText = (text) => {
  const onSuccess = () => {
    copiedId.value = text
    window.setTimeout(() => {
      if (copiedId.value === text) copiedId.value = ''
    }, 1800)
    toast.success({ message: t('models.copySuccess', { model: text }), duration: 2000 })
  }
  const onFailure = () => {
    toast.error(t('models.copyFailed'))
  }
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(onSuccess).catch(() => {
      onFailure()
    })
    return
  }
  let textArea
  try {
    textArea = document.createElement('textarea')
    textArea.value = text
    textArea.style.top = '0'
    textArea.style.left = '0'
    textArea.style.position = 'fixed'
    textArea.style.opacity = '0'
    document.body.appendChild(textArea)
    textArea.focus()
    textArea.select()
    const successful = document.execCommand('copy')
    successful ? onSuccess() : onFailure()
  } catch {
    onFailure()
  } finally {
    if (textArea && textArea.parentNode) textArea.parentNode.removeChild(textArea)
  }
}

watch(
  () => props.modelValue,
  (newValue) => {
    visible.value = newValue
  },
)

watch(
  () => props.configId,
  (newId) => {
    if (newId && props.modelValue) fetchModels()
  },
  { immediate: true },
)

const handleClose = () => {
  emit('update:modelValue', false)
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
.models-body {
  min-height: 180px;
}
.models-controls {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.models-search {
  flex: 1 1 220px;
  max-width: none;
}
.models-search input {
  height: 36px;
}
.models-hint {
  color: var(--text-muted);
  font-size: 11.5px;
}
.model-list {
  max-height: 460px;
  overflow-y: auto;
  margin: 0 -24px;
  padding: 0 24px;
}
.model-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 130px 96px;
  align-items: center;
  gap: 12px;
  min-height: 58px;
  padding: 8px;
  border-bottom: 1px solid var(--border);
  border-radius: 9px;
}
.model-row:last-child {
  border-bottom: 0;
}
.model-row:not(.model-row-head) {
  content-visibility: auto;
  contain-intrinsic-size: auto 58px;
}
.model-row:not(.model-row-head):hover {
  background: var(--bg-hover);
}
.model-row-head {
  min-height: 34px;
  padding-top: 0;
  padding-bottom: 0;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.085em;
  text-transform: uppercase;
}
.model-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.model-id {
  color: var(--text);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.model-name {
  color: var(--text-muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.model-context {
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.model-actions {
  display: flex;
  justify-content: flex-end;
}
.align-right {
  text-align: right;
}
.btn-compact {
  min-height: 32px;
  padding: 0 10px;
  font-size: 11.5px;
}
.error-panel {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 14px;
  border: 1px solid color-mix(in srgb, var(--danger) 28%, transparent);
  border-radius: 12px;
  background: var(--danger-soft);
  color: var(--danger);
}
.error-title {
  margin-bottom: 8px;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}
.model-skeleton {
  border-bottom: 1px solid var(--border);
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
}
@media (max-width: 768px) {
  .model-list {
    max-height: none;
    overflow-y: visible;
    margin: 0 -18px;
    padding: 0 18px;
  }
}

@media (max-width: 640px) {
  .model-row-head {
    display: none;
  }
  .model-row {
    grid-template-columns: 1fr auto;
    grid-template-areas:
      'main actions'
      'context actions';
    gap: 4px 10px;
    padding: 12px 6px;
    contain-intrinsic-size: auto 96px;
  }
  .model-main { grid-area: main; }
  .model-context { grid-area: context; font-size: 11px; }
  .model-actions { grid-area: actions; }
}

@media (max-width: 420px) {
  .model-list {
    margin: 0 -16px;
    padding: 0 16px;
  }
}
</style>
