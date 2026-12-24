<template>
  <AppModal
    v-model="visible"
    width="760px"
    :aria-label="t('keyManager.title', { name: configName })"
    :close-on-backdrop="false"
    @closed="handleClose"
  >
    <template #header>
      <div class="dialog-heading">
        <div class="dialog-heading-icon"><KeyRound :size="17" /></div>
        <div>
          <div class="dialog-heading-title">{{ t('keyManager.title', { name: configName }) }}</div>
          <div class="dialog-heading-sub">{{ t('keyManager.poolCount', { count: keys.length }) }}</div>
        </div>
      </div>
    </template>

    <div class="key-toolbar">
      <div class="key-add-field">
        <div class="search-box key-input-box">
          <KeyRound :size="15" />
          <input
            v-model="newKeyForm.key_value"
            type="text"
            autocomplete="off"
            :placeholder="t('keyManager.placeholder')"
            :aria-label="t('keyManager.newKey')"
            @keydown.enter.prevent="handleAddNewKey"
          />
        </div>
        <button class="btn btn-primary" type="button" :disabled="addLoading" @click="handleAddNewKey">
          <LoaderCircle v-if="addLoading" class="spin" :size="15" />
          <Plus v-else :size="15" />
          <span>{{ t('keyManager.add') }}</span>
        </button>
      </div>
      <div class="key-toolbar-actions">
        <button class="btn btn-ghost btn-compact" type="button" @click="showBatchImport = true">
          <Upload :size="14" /> <span>{{ t('keyManager.batchImport') }}</span>
        </button>
        <button class="btn btn-ghost btn-compact" type="button" :disabled="keys.length === 0 || exportLoading" @click="handleExportKeys">
          <LoaderCircle v-if="exportLoading" class="spin" :size="14" />
          <Download v-else :size="14" /> <span>{{ t('keyManager.export') }}</span>
        </button>
        <button class="btn btn-danger btn-compact" type="button" :disabled="keys.length === 0 || clearAllLoading" @click="handleClearAllKeys">
          <LoaderCircle v-if="clearAllLoading" class="spin" :size="14" />
          <Trash2 v-else :size="14" />
          <span>{{ t('keyManager.clearAll') }}</span>
        </button>
      </div>
    </div>

    <div v-if="loading" class="key-list" aria-busy="true">
      <div v-for="n in 4" :key="n" class="skeleton-row key-skeleton">
        <div class="skeleton line wide"></div>
        <div class="skeleton line short"></div>
      </div>
    </div>
    <div v-else-if="keys.length === 0" class="empty-state">
      <div class="empty-icon"><KeyRound :size="20" /></div>
      <div class="empty-title">{{ t('keyManager.emptyTitle') }}</div>
      <div class="empty-hint">{{ t('keyManager.emptyHint') }}</div>
    </div>
    <div v-else class="key-list">
      <div class="key-row key-row-head" aria-hidden="true">
        <div>#</div>
        <div>{{ t('keyManager.table.key') }}</div>
        <div>{{ t('keyManager.table.status') }}</div>
        <div class="align-right">{{ t('keyManager.table.actions') }}</div>
      </div>
      <div v-for="(key, index) in keys" :key="key.id" class="key-row">
        <div class="key-index mono">{{ String(index + 1).padStart(2, '0') }}</div>
        <div class="key-value mono">{{ key.masked }}</div>
        <div class="key-status">
          <button
            class="switch small"
            type="button"
            role="switch"
            :aria-checked="key.is_active"
            :class="{ on: key.is_active }"
            :disabled="togglingIds.has(key.id)"
            :aria-label="key.is_active ? t('keyManager.activeAria') : t('keyManager.disabledAria')"
            @click="handleStatusChange(key)"
          >
            <span></span>
          </button>
          <span class="key-status-text">{{ key.is_active ? t('keyManager.active') : t('keyManager.disabled') }}</span>
        </div>
        <div class="key-actions">
          <button
            class="icon-btn danger"
            type="button"
            :aria-label="t('keyManager.delete')"
            :title="t('keyManager.delete')"
            @click="handleDeleteKey(key)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <button class="btn btn-ghost" type="button" @click="visible = false">{{ t('keyManager.close') }}</button>
      </div>
    </template>

    <AppModal v-model="showBatchImport" width="580px" :title="t('keyManager.batchImportTitle')" :close-on-backdrop="false">
      <p class="batch-import-tip">{{ t('keyManager.batchImportTip') }}</p>
      <div class="search-box batch-textarea-wrap">
        <textarea
          v-model="batchImportForm.keys"
          rows="10"
          spellcheck="false"
          :placeholder="t('keyManager.batchImportPlaceholder')"
          :aria-label="t('keyManager.batchImportLabel')"
        ></textarea>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <button class="btn btn-ghost" type="button" @click="showBatchImport = false">{{ t('common.cancel') }}</button>
          <button class="btn btn-primary" type="button" :disabled="batchImportLoading" @click="handleBatchImport">
            <LoaderCircle v-if="batchImportLoading" class="spin" :size="15" />
            <span>{{ t('keyManager.batchImportConfirm') }}</span>
          </button>
        </div>
      </template>
    </AppModal>
  </AppModal>
</template>

<script setup>
import { ref, reactive, watch } from 'vue'
import { Download, KeyRound, LoaderCircle, Plus, Trash2, Upload } from '@lucide/vue'
import {
  getKeysForConfig,
  addApiKeyToConfig,
  updateApiKeyStatus,
  deleteApiKey,
  batchImportApiKeys,
  clearAllApiKeys,
  exportKeysForConfig,
} from '../api'
import { toast, confirmDialog, promptDialog, toastApiError } from '../ui/feedback'
import { t } from '../i18n'
import AppModal from './AppModal.vue'


const props = defineProps({
  modelValue: Boolean,
  configId: Number,
  configName: String,
})

const emit = defineEmits(['update:modelValue'])

const visible = ref(props.modelValue)
const keys = ref([])
const loading = ref(false)
const addLoading = ref(false)
const batchImportLoading = ref(false)
const clearAllLoading = ref(false)
const exportLoading = ref(false)
const showBatchImport = ref(false)
const togglingIds = reactive(new Set())

const newKeyForm = reactive({ key_value: '', is_active: true })
const batchImportForm = reactive({ keys: '' })

const fetchKeys = async () => {
  if (!props.configId || props.configId <= 0) {
    keys.value = []
    return
  }
  loading.value = true
  try {
    const response = await getKeysForConfig(props.configId)
    keys.value = (response.data || []).map((key) => ({
      ...key,
      masked: key.key_masked || key.key_value || '',
    }))
  } catch (error) {
    toastApiError(error, t('keyManager.messages.loadFailed'))
  } finally {
    loading.value = false
  }
}

const handleAddNewKey = async () => {
  if (!newKeyForm.key_value.trim()) {
    toast.warning(t('keyManager.messages.keyRequired'))
    return
  }
  addLoading.value = true
  try {
    await addApiKeyToConfig(props.configId, { ...newKeyForm, key_value: newKeyForm.key_value.trim() })
    toast.success(t('keyManager.messages.addSuccess'))
    newKeyForm.key_value = ''
    await fetchKeys()
  } catch (error) {
    toastApiError(error, t('keyManager.messages.addFailed'))
  } finally {
    addLoading.value = false
  }
}

const handleStatusChange = async (row) => {
  if (togglingIds.has(row.id)) return
  const originalStatus = row.is_active
  togglingIds.add(row.id)
  row.is_active = !originalStatus
  try {
    await updateApiKeyStatus(row.id, row.is_active)
    toast.success(t('keyManager.messages.statusUpdateSuccess'))
  } catch (error) {
    row.is_active = originalStatus
    toastApiError(error, t('keyManager.messages.statusUpdateFailed'))
  } finally {
    togglingIds.delete(row.id)
  }
}

const handleDeleteKey = async (key) => {
  const ok = await confirmDialog({
    title: t('keyManager.delete'),
    message: t('keyManager.deleteConfirm'),
    confirmText: t('keyManager.delete'),
    cancelText: t('common.cancel'),
    danger: true,
  })
  if (!ok) return
  try {
    await deleteApiKey(key.id)
    toast.success(t('keyManager.messages.deleteSuccess'))
    await fetchKeys()
  } catch (error) {
    toastApiError(error, t('keyManager.messages.deleteFailed'))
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
    if (newId && props.modelValue) fetchKeys()
  },
  { immediate: true },
)

const handleBatchImport = async () => {
  if (!batchImportForm.keys.trim()) {
    toast.warning(t('keyManager.messages.keysRequired'))
    return
  }
  const keyList = batchImportForm.keys
    .split('\n')
    .map((key) => key.trim())
    .filter((key) => key.length > 0)
  if (keyList.length === 0) {
    toast.warning(t('keyManager.messages.noValidKeys'))
    return
  }
  batchImportLoading.value = true
  try {
    const response = await batchImportApiKeys(props.configId, { keys: keyList })
    const { success_count, failed_count } = response.data
    if (failed_count === 0) {
      toast.success(t('keyManager.messages.batchImportSuccess', { count: success_count }))
    } else if (success_count === 0) {
      toast.error(t('keyManager.messages.batchImportFailed', { count: failed_count }))
    } else {
      toast.warning(t('keyManager.messages.batchImportPartial', { success: success_count, failed: failed_count }))
    }
    batchImportForm.keys = ''
    showBatchImport.value = false
    await fetchKeys()
  } catch (error) {
    toastApiError(error, t('keyManager.messages.batchImportError'))
  } finally {
    batchImportLoading.value = false
  }
}

const handleClearAllKeys = async () => {
  if (keys.value.length === 0) {
    toast.warning(t('keyManager.messages.noKeysToClear'))
    return
  }
  const ok = await confirmDialog({
    title: t('keyManager.clearAllTitle'),
    message: t('keyManager.clearAllConfirm', { count: keys.value.length }),
    confirmText: t('keyManager.clearAllConfirmBtn'),
    cancelText: t('common.cancel'),
    danger: true,
  })
  if (ok) await confirmClearAllKeys()
}

const confirmClearAllKeys = async () => {
  clearAllLoading.value = true
  try {
    const response = await clearAllApiKeys(props.configId)
    toast.success(t('keyManager.messages.clearAllSuccess', { count: response.data.deleted_count }))
    await fetchKeys()
  } catch (error) {
    toastApiError(error, t('keyManager.messages.clearAllFailed'))
  } finally {
    clearAllLoading.value = false
  }
}

const downloadKeys = (keysToExport) => {
  const blob = new Blob([keysToExport.join('\n')], { type: 'text/plain;charset=utf-8' })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.setAttribute('href', url)
  const timestamp = new Date().toISOString().slice(0, 19).replace(/[:-]/g, '')
  link.setAttribute('download', `${props.configName}_keys_${timestamp}.txt`)
  link.style.visibility = 'hidden'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

const handleExportKeys = async () => {
  if (keys.value.length === 0) {
    toast.warning(t('keyManager.messages.noKeysToExport'))
    return
  }
  const activeCount = keys.value.filter((key) => key.is_active).length
  if (activeCount === 0) {
    toast.warning(t('keyManager.messages.noActiveKeysToExport'))
    return
  }
  const password = await promptDialog({
    title: t('keyManager.export'),
    message: t('keyManager.exportPasswordPrompt', { count: activeCount }),
    confirmText: t('keyManager.export'),
    cancelText: t('common.cancel'),
    placeholder: t('keyManager.exportPasswordPlaceholder'),
    validator: (value) => (value && value.length > 0 ? true : t('keyManager.exportPasswordRequired')),
  })
  if (password === null) return
  exportLoading.value = true
  try {
    const response = await exportKeysForConfig(props.configId, password)
    const exported = Array.isArray(response.data?.keys) ? response.data.keys : []
    if (exported.length === 0) {
      toast.warning(t('keyManager.messages.noActiveKeysToExport'))
      return
    }
    downloadKeys(exported)
    toast.success(t('keyManager.messages.exportSuccess', { count: response.data?.count ?? exported.length }))
  } catch (error) {
    toastApiError(error, t('keyManager.messages.exportFailed'))
  } finally {
    exportLoading.value = false
  }
}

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
.key-toolbar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 16px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--border);
}
.key-add-field {
  display: flex;
  gap: 8px;
}
.key-input-box {
  flex: 1;
  max-width: none;
}
.key-input-box input {
  height: 40px;
  font-family: var(--font-mono);
  font-size: 12px;
}
.key-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.btn-compact {
  min-height: 34px;
  padding: 0 11px;
  font-size: 12px;
}
.key-list {
  max-height: 460px;
  overflow-y: auto;
  margin: 0 -24px;
  padding: 0 24px;
}
.key-row {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) 130px 48px;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding: 8px 8px;
  border-bottom: 1px solid var(--border);
  border-radius: 9px;
}
.key-row:last-child {
  border-bottom: 0;
}
.key-row:not(.key-row-head) {
  content-visibility: auto;
  contain-intrinsic-size: auto 56px;
}
.key-row:not(.key-row-head):hover {
  background: var(--bg-hover);
}
.key-row-head {
  min-height: 34px;
  padding-top: 0;
  padding-bottom: 0;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.085em;
  text-transform: uppercase;
  border-bottom: 1px solid var(--border);
}
.key-index {
  color: var(--text-muted);
  font-size: 10.5px;
}
.key-value {
  font-size: 12px;
  color: var(--text);
  overflow-wrap: anywhere;
}
.key-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.key-status-text {
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
}
.key-actions {
  display: flex;
  justify-content: flex-end;
}
.align-right {
  text-align: right;
}
.key-skeleton {
  border-bottom: 1px solid var(--border);
}
.batch-import-tip {
  margin: 0 0 12px;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.55;
}
.batch-textarea-wrap {
  max-width: none;
}
.batch-textarea-wrap > svg {
  display: none;
}
.batch-textarea-wrap textarea {
  width: 100%;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-input);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
  outline: none;
}
.batch-textarea-wrap textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-soft);
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
}
@media (max-width: 768px) {
  .key-list {
    max-height: none;
    overflow-y: visible;
    margin: 0 -18px;
    padding: 0 18px;
  }
}

@media (max-width: 640px) {
  .key-add-field {
    flex-direction: column;
  }
  .key-add-field .btn {
    width: 100%;
  }
  .key-row-head {
    display: none;
  }
  .key-row {
    grid-template-columns: 34px minmax(0, 1fr) auto;
    grid-template-areas:
      'index value actions'
      'index status status';
    gap: 4px 9px;
    padding: 12px 6px;
    contain-intrinsic-size: auto 104px;
  }
  .key-index {
    grid-area: index;
    align-self: start;
    padding-top: 2px;
  }
  .key-value {
    grid-area: value;
  }
  .key-status {
    grid-area: status;
  }
  .key-actions {
    grid-area: actions;
    align-self: start;
  }
}

@media (max-width: 420px) {
  .key-list {
    margin: 0 -16px;
    padding: 0 16px;
  }
}
</style>
