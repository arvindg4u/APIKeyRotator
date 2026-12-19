<template>
  <el-dialog
    :model-value="modelValue"
    :title="$t('oauth.title')"
    width="70%"
    class="responsive-dialog"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div class="oauth-toolbar">
      <el-button type="primary" :loading="starting" @click="connectAccount">
        {{ $t('oauth.connect') }}
      </el-button>
      <el-button :loading="pasting" @click="pasteCallback">{{ $t('oauth.pasteCallback') }}</el-button>
      <el-button :loading="loading" @click="load">{{ $t('oauth.refresh') }}</el-button>
    </div>

    <el-table :data="credentials" v-loading="loading" style="width: 100%">
      <el-table-column prop="label" :label="$t('oauth.columns.label')" min-width="150" />
      <el-table-column prop="account_id" :label="$t('oauth.columns.account')" min-width="180">
        <template #default="scope">{{ scope.row.account_id || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('oauth.columns.status')" width="130">
        <template #default="scope">
          <el-tag :type="statusType(scope.row.status)" size="small">{{ scope.row.status }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="$t('oauth.columns.expires')" width="130">
        <template #default="scope">{{ formatExpires(scope.row.expires_in) }}</template>
      </el-table-column>
      <el-table-column :label="$t('oauth.columns.error')" min-width="180">
        <template #default="scope">{{ scope.row.last_error || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('oauth.columns.actions')" width="110">
        <template #default="scope">
          <el-button size="small" type="danger" @click="removeCredential(scope.row)">
            {{ $t('oauth.remove') }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </el-dialog>
</template>

<script setup>
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { getOAuthCredentials, startElevenLabsOAuth, completeElevenLabsOAuth, deleteOAuthCredential } from '../api'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  config: { type: Object, required: true },
})
defineEmits(['update:modelValue'])

const { t } = useI18n()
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
    ElMessage.error(t('oauth.loadFailed'))
  } finally {
    loading.value = false
  }
}

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) load()
  },
)

const connectAccount = async () => {
  try {
    const { value } = await ElMessageBox.prompt(
      t('oauth.labelPrompt'),
      t('oauth.connect'),
      {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        inputPlaceholder: t('oauth.labelPlaceholder'),
        inputValidator: (v) => !!(v && v.trim()) || t('oauth.labelRequired'),
      },
    )
    starting.value = true
    const response = await startElevenLabsOAuth(props.config.slug, value.trim())
    if (response.data.authorization_url) {
      window.location.assign(response.data.authorization_url)
    }
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(t('oauth.startFailed'))
    }
  } finally {
    starting.value = false
  }
}

const pasteCallback = async () => {
  try {
    const { value } = await ElMessageBox.prompt(
      t('oauth.pastePrompt'),
      t('oauth.pasteCallback'),
      {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        inputPlaceholder: 'https://api-key-rotator.../oauth/elevenlabs/callback?code=...&state=...',
        inputValidator: (v) => !!(v && v.trim()) || t('oauth.pasteRequired'),
      },
    )
    pasting.value = true
    const response = await completeElevenLabsOAuth(value.trim())
    ElMessage.success(t('oauth.completeSuccess', { label: response.data.label || '' }))
    await load()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(error?.response?.data?.error || t('oauth.completeFailed'))
    }
  } finally {
    pasting.value = false
  }
}

const removeCredential = async (row) => {
  try {
    await ElMessageBox.confirm(
      t('oauth.removeConfirm', { label: row.label || row.account_id || row.id }),
      t('oauth.remove'),
      { type: 'warning', confirmButtonText: t('common.confirm'), cancelButtonText: t('common.cancel') },
    )
    await deleteOAuthCredential(row.id)
    ElMessage.success(t('oauth.removeSuccess'))
    await load()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(t('oauth.removeFailed'))
  }
}

const statusType = (status) => {
  if (status === 'active') return 'success'
  if (status === 'needs_reauth') return 'danger'
  if (status === 'cooldown') return 'warning'
  return 'info'
}

const formatExpires = (seconds) => {
  if (seconds === null || seconds === undefined) return '-'
  if (seconds <= 0) return 'expired'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
</script>

<style scoped>
.oauth-toolbar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
</style>