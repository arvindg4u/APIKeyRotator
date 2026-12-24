<template>
  <div class="page dashboard-page">
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ $t('dashboard.title') }}</h1>
        <p class="page-subtitle">{{ $t('dashboard.subtitle') }}</p>
      </div>
      <div class="page-actions">
        <button class="icon-btn refresh-btn" type="button" :aria-label="$t('dashboard.refreshAria')" :title="$t('dashboard.refresh')" :disabled="loading" @click="fetchConfigs">
          <RefreshCw :size="18" :class="{ spin: loading }" />
        </button>
        <button class="btn btn-primary" type="button" @click="openCreateDialog">
          <Plus :size="17" />
          <span>{{ $t('dashboard.createButton') }}</span>
        </button>
      </div>
    </header>

    <section class="stat-grid" :aria-label="$t('dashboard.summaryLabel')">
      <article class="stat-card">
        <div class="stat-icon"><Boxes :size="18" /></div>
        <div>
          <div class="stat-label">{{ $t('dashboard.stats.total') }}</div>
          <div class="stat-value">{{ stats.total }}</div>
          <div class="stat-note">{{ $t('dashboard.statsNotes.total') }}</div>
        </div>
      </article>
      <article class="stat-card">
        <div class="stat-icon success"><Activity :size="18" /></div>
        <div>
          <div class="stat-label">{{ $t('dashboard.stats.active') }}</div>
          <div class="stat-value">{{ stats.active }}</div>
          <div class="stat-note">{{ $t('dashboard.statsNotes.paused', { count: stats.total - stats.active }) }}</div>
        </div>
      </article>
      <article class="stat-card">
        <div class="stat-icon cyan"><KeyRound :size="18" /></div>
        <div>
          <div class="stat-label">{{ $t('dashboard.stats.keys') }}</div>
          <div class="stat-value">{{ stats.keys }}</div>
          <div class="stat-note">{{ $t('dashboard.statsNotes.keys') }}</div>
        </div>
      </article>
      <article class="stat-card">
        <div class="stat-icon"><ShieldCheck :size="18" /></div>
        <div>
          <div class="stat-label">{{ $t('dashboard.stats.activeKeys') }}</div>
          <div class="stat-value">{{ stats.activeKeys }}</div>
          <div class="stat-note">{{ $t('dashboard.statsNotes.disabled', { count: stats.keys - stats.activeKeys }) }}</div>
        </div>
      </article>
    </section>

    <section class="panel services-panel" :aria-label="$t('dashboard.servicesLabel')">
      <div class="toolbar">
        <div class="search-box">
          <Search :size="16" />
          <input
            v-model="searchQuery"
            type="search"
            :placeholder="$t('dashboard.searchPlaceholder')"
            :aria-label="$t('dashboard.searchPlaceholder')"
          />
        </div>
        <div class="filter-chips" role="group" :aria-label="$t('dashboard.filterLabel')">
          <button
            v-for="filter in typeFilters"
            :key="filter.value"
            class="chip"
            :class="{ active: typeFilter === filter.value }"
            type="button"
            :aria-pressed="typeFilter === filter.value"
            @click="typeFilter = filter.value"
          >
            {{ filter.label }}
            <span class="chip-count">{{ filter.count }}</span>
          </button>
        </div>
      </div>

      <div v-if="loading && configs.length === 0" class="service-list" aria-busy="true" :aria-label="$t('dashboard.loadingServices')">
        <div v-for="n in 4" :key="n" class="skeleton-row">
          <div class="skeleton circle"></div>
          <div class="skeleton line wide"></div>
          <div class="skeleton line short"></div>
        </div>
      </div>

      <div v-else-if="loadError && configs.length === 0" class="empty-state error-state" role="alert">
        <div class="empty-icon danger"><AlertTriangle :size="20" /></div>
        <div class="empty-title">{{ $t('dashboard.loadErrorTitle') }}</div>
        <div class="empty-hint">{{ $t('dashboard.loadErrorHint') }}</div>
        <button class="btn btn-primary" type="button" @click="fetchConfigs">
          <RefreshCw :size="15" /> {{ $t('common.retry') }}
        </button>
      </div>

      <template v-else>
        <div v-if="loadError" class="inline-error" role="alert">
          <AlertTriangle :size="15" />
          <span>{{ $t('dashboard.staleError') }}</span>
          <button class="btn btn-ghost btn-compact" type="button" @click="fetchConfigs">
            <RefreshCw :size="13" /> {{ $t('common.retry') }}
          </button>
        </div>
        <div v-if="filteredConfigs.length === 0" class="empty-state">
          <div class="empty-icon">
            <Search v-if="hasActiveFilters" :size="20" />
            <Boxes v-else :size="20" />
          </div>
          <div class="empty-title">{{ hasActiveFilters ? $t('dashboard.emptyFilteredTitle') : $t('dashboard.emptyTitle') }}</div>
          <div class="empty-hint">{{ hasActiveFilters ? $t('dashboard.emptyFilteredHint') : $t('dashboard.emptyHint') }}</div>
          <button v-if="hasActiveFilters" class="btn btn-ghost" type="button" @click="clearFilters">
            <X :size="15" /> {{ $t('dashboard.clearFilters') }}
          </button>
          <button v-else class="btn btn-primary" type="button" @click="openCreateDialog">
            <Plus :size="15" /> {{ $t('dashboard.createButton') }}
          </button>
        </div>

        <div v-else class="service-list">
          <div class="service-row service-row-head" aria-hidden="true">
            <div>{{ $t('dashboard.table.service') }}</div>
            <div>{{ $t('dashboard.table.type') }}</div>
            <div>{{ $t('dashboard.table.target') }}</div>
            <div>{{ $t('dashboard.table.keys') }}</div>
            <div>{{ $t('dashboard.table.status') }}</div>
            <div class="align-right">{{ $t('dashboard.table.actions') }}</div>
          </div>
        <div v-for="config in filteredConfigs" :key="config.id" class="service-row">
          <div class="service-main">
            <div class="service-avatar" :class="typeClass(config.config_type)">
              <component :is="typeIcon(config.config_type)" :size="18" />
            </div>
            <div class="service-text">
              <div class="service-name">{{ config.name }}</div>
              <div class="service-slug mono">{{ config.slug }}</div>
            </div>
          </div>

          <div class="service-type">
            <span class="badge" :class="typeBadgeClass(config.config_type)">{{ config.config_type }}</span>
          </div>

          <div class="service-target">
            <span class="mono" :title="targetOf(config)">{{ targetOf(config) || '—' }}</span>
          </div>

          <div class="service-keys">
            <KeyRound :size="14" />
            <span>{{ (config.api_keys || []).length }}</span>
          </div>

          <div class="service-status">
            <button
              class="switch"
              type="button"
              role="switch"
              :aria-checked="config.is_active"
              :aria-label="config.is_active ? $t('dashboard.statusActive') : $t('dashboard.statusPaused')"
              :class="{ on: config.is_active }"
              :disabled="statusBusyIds.has(config.id)"
              @click="handleStatusChange(config)"
            >
              <span></span>
            </button>
            <span class="status-text">{{ config.is_active ? $t('dashboard.statusActive') : $t('dashboard.statusPaused') }}</span>
          </div>

          <div class="service-actions">
            <button class="icon-btn" type="button" :aria-label="$t('dashboard.actions.copy')" :title="$t('dashboard.actions.copy')" @click="handleCopy(config)">
              <Copy :size="16" />
            </button>
            <button class="icon-btn" type="button" :aria-label="$t('dashboard.actions.edit')" :title="$t('dashboard.actions.edit')" @click="handleEdit(config)">
              <Pencil :size="16" />
            </button>
            <button class="icon-btn" type="button" :aria-label="$t('dashboard.actions.manageKeys')" :title="$t('dashboard.actions.manageKeys')" @click="openKeyManager(config)">
              <KeyRound :size="16" />
            </button>
            <button
              v-if="config.config_type === 'LLM'"
              class="icon-btn"
              type="button"
              :aria-label="$t('dashboard.actions.models')"
              :title="$t('dashboard.actions.models')"
              @click="openModelList(config)"
            >
              <Boxes :size="16" />
            </button>
            <button
              v-if="config.api_format === 'elevenlabs_mcp' && supportsOAuthMcp"
              class="icon-btn"
              type="button"
              :aria-label="$t('dashboard.actions.oauthAccounts')"
              :title="$t('dashboard.actions.oauthAccounts')"
              @click="openOAuthManager(config)"
            >
              <ShieldCheck :size="16" />
            </button>
            <button class="icon-btn danger" type="button" :aria-label="$t('dashboard.delete')" :title="$t('dashboard.delete')" @click="handleDelete(config)">
              <Trash2 :size="16" />
            </button>
          </div>
        </div>
        </div>
      </template>
    </section>

    <AppModal v-model="dialogVisible" width="700px" :close-on-backdrop="false" :aria-label="dialogTitle" @closed="resetForm">
      <template #header>
        <div class="dialog-heading">
          <div class="dialog-heading-icon">
            <Pencil v-if="isEditMode" :size="17" />
            <Plus v-else :size="17" />
          </div>
          <div>
            <div class="dialog-heading-title">{{ dialogTitle }}</div>
            <div class="dialog-heading-sub">{{ isEditMode ? $t('dashboard.editSubtitle') : $t('dashboard.createSubtitle') }}</div>
          </div>
        </div>
      </template>

      <form class="config-form" novalidate @submit.prevent="submitForm">
        <div class="field" :class="{ invalid: formErrors.config_type }">
          <label class="field-label">{{ $t('dashboard.form.type') }}</label>
          <div class="type-picker" role="group" :aria-label="$t('dashboard.form.type')">
            <button
              v-for="option in typeOptions"
              :key="option.value"
              class="type-option"
              :class="{ active: configForm.config_type === option.value }"
              type="button"
              :disabled="isEditMode"
              :aria-pressed="configForm.config_type === option.value"
              @click="selectType(option.value)"
            >
              <span class="type-option-icon"><component :is="option.icon" :size="18" /></span>
              <span class="type-option-text">
                <strong>{{ option.label }}</strong>
                <small>{{ option.hint }}</small>
              </span>
            </button>
          </div>
          <p v-if="formErrors.config_type" class="field-error" role="alert">{{ formErrors.config_type }}</p>
        </div>

        <div class="form-grid">
          <div class="field" :class="{ invalid: formErrors.name }">
            <label class="field-label" for="config-name">{{ $t('dashboard.form.name') }}</label>
            <input
              id="config-name"
              v-model="configForm.name"
              class="text-input"
              type="text"
              :placeholder="$t('dashboard.form.namePlaceholder')"
              :aria-invalid="formErrors.name ? 'true' : undefined"
              @input="clearFormError('name')"
              @blur="validateField('name')"
            />
            <p v-if="formErrors.name" class="field-error" role="alert">{{ formErrors.name }}</p>
          </div>
          <div class="field" :class="{ invalid: formErrors.slug }">
            <label class="field-label" for="config-slug">{{ $t('dashboard.form.slug') }}</label>
            <input
              id="config-slug"
              v-model="configForm.slug"
              class="text-input"
              type="text"
              :placeholder="$t('dashboard.form.slugPlaceholder')"
              :aria-invalid="formErrors.slug ? 'true' : undefined"
              @input="clearFormError('slug')"
              @blur="validateField('slug')"
            />
            <p v-if="formErrors.slug" class="field-error" role="alert">{{ formErrors.slug }}</p>
          </div>
        </div>

        <template v-if="configForm.config_type === 'GENERIC'">
          <div class="form-grid">
            <div class="field" :class="{ invalid: formErrors.api_format }">
              <label class="field-label" for="config-generic-provider">{{ $t('dashboard.form.provider') }}</label>
              <select id="config-generic-provider" v-model="configForm.api_format" class="select-input" @change="clearFormError('api_format')">
                <option :value="'generic'">{{ $t('dashboard.form.genericApi') }}</option>
                <option :value="'elevenlabs'">{{ $t('dashboard.form.elevenlabs') }}</option>
                <option v-if="supportsOAuthMcp || configForm.api_format === 'elevenlabs_mcp'" :value="'elevenlabs_mcp'">{{ $t('dashboard.form.elevenlabsOAuthMcp') }}</option>
              </select>
              <p v-if="formErrors.api_format" class="field-error" role="alert">{{ formErrors.api_format }}</p>
            </div>
            <div v-if="!isPresetGeneric" class="field" :class="{ invalid: formErrors.method }">
              <label class="field-label" for="config-method">{{ $t('dashboard.form.method') }}</label>
              <select id="config-method" v-model="configForm.method" class="select-input" @change="clearFormError('method')">
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="DELETE">DELETE</option>
              </select>
              <p v-if="formErrors.method" class="field-error" role="alert">{{ formErrors.method }}</p>
            </div>
          </div>
          <div class="field" :class="{ invalid: formErrors.target_url }">
            <label class="field-label" for="config-target-url">{{ $t('dashboard.form.targetUrl') }}</label>
            <input
              id="config-target-url"
              v-model="configForm.target_url"
              class="text-input"
              type="text"
              :placeholder="$t('dashboard.form.targetUrlPlaceholder')"
              :aria-invalid="formErrors.target_url ? 'true' : undefined"
              @input="clearFormError('target_url')"
              @blur="validateField('target_url')"
            />
            <p v-if="formErrors.target_url" class="field-error" role="alert">{{ formErrors.target_url }}</p>
          </div>
          <div v-if="configForm.api_format === 'elevenlabs_mcp' && supportsOAuthMcp" class="field">
            <label class="field-label">{{ $t('dashboard.form.hideAgentTools') }}</label>
            <div class="switch-field">
              <button
                class="switch"
                type="button"
                role="switch"
                :aria-checked="configForm.hide_agent_tools"
                :aria-label="$t('dashboard.form.hideAgentTools')"
                :class="{ on: configForm.hide_agent_tools }"
                @click="configForm.hide_agent_tools = !configForm.hide_agent_tools"
              >
                <span></span>
              </button>
              <span class="form-help">{{ $t('dashboard.form.hideAgentToolsHelp') }}</span>
            </div>
          </div>
        </template>

        <template v-if="configForm.config_type === 'LLM'">
          <div class="form-grid">
            <div class="field" :class="{ invalid: formErrors.api_format }">
              <label class="field-label" for="config-llm-format">{{ $t('dashboard.form.apiFormat') }}</label>
              <select id="config-llm-format" v-model="configForm.api_format" class="select-input" @change="clearFormError('api_format')">
                <option value="openai_compatible">{{ $t('dashboard.form.openaiCompatible') }}</option>
                <option value="gemini_native">{{ $t('dashboard.form.geminiNative') }}</option>
                <option value="anthropic_native">{{ $t('dashboard.form.anthropicNative') }}</option>
              </select>
              <p v-if="formErrors.api_format" class="field-error" role="alert">{{ formErrors.api_format }}</p>
            </div>
            <div class="field">
              <label class="field-label" for="config-output-format">
                <span class="label-with-help">
                  {{ $t('dashboard.form.outputFormat') }}
                  <span class="help-icon" tabindex="0" :title="$t('dashboard.form.outputFormatHelpText')" :aria-label="$t('dashboard.form.outputFormatHelpText')">
                    <CircleHelp :size="14" />
                  </span>
                </span>
              </label>
              <select id="config-output-format" v-model="configForm.output_format" class="select-input">
                <option value="none">{{ $t('dashboard.form.outputFormatNone') }}</option>
                <option value="openai">{{ $t('dashboard.form.outputFormatOpenai') }}</option>
                <option value="openai_responses">{{ $t('dashboard.form.outputFormatOpenaiResponses') }}</option>
                <option value="anthropic">{{ $t('dashboard.form.outputFormatAnthropic') }}</option>
                <option value="gemini">{{ $t('dashboard.form.outputFormatGemini') }}</option>
              </select>
            </div>
          </div>
          <div class="field" :class="{ invalid: formErrors.target_base_url }">
            <label class="field-label" for="config-target-base-url">{{ $t('dashboard.form.targetBaseUrl') }}</label>
            <input
              id="config-target-base-url"
              v-model="configForm.target_base_url"
              class="text-input"
              type="text"
              :placeholder="$t('dashboard.form.targetBaseUrlPlaceholder')"
              :aria-invalid="formErrors.target_base_url ? 'true' : undefined"
              @input="clearFormError('target_base_url')"
              @blur="validateField('target_base_url')"
            />
            <p v-if="formErrors.target_base_url" class="field-error" role="alert">{{ formErrors.target_base_url }}</p>
          </div>
        </template>

        <template v-if="configForm.config_type === 'SEARCH'">
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="config-search-provider">{{ $t('dashboard.form.provider') }}</label>
              <select id="config-search-provider" v-model="configForm.api_format" class="select-input">
                <option value="tavily">{{ $t('dashboard.form.tavily') }}</option>
              </select>
            </div>
            <div class="field" :class="{ invalid: formErrors.target_base_url }">
              <label class="field-label" for="config-search-base-url">{{ $t('dashboard.form.targetBaseUrl') }}</label>
              <input
                id="config-search-base-url"
                v-model="configForm.target_base_url"
                class="text-input"
                type="text"
                :placeholder="$t('dashboard.form.searchBaseUrlPlaceholder')"
                :aria-invalid="formErrors.target_base_url ? 'true' : undefined"
                @input="clearFormError('target_base_url')"
                @blur="validateField('target_base_url')"
              />
              <p v-if="formErrors.target_base_url" class="field-error" role="alert">{{ formErrors.target_base_url }}</p>
            </div>
          </div>
        </template>

        <div v-if="configForm.config_type !== 'SEARCH' && !isPresetGeneric" class="form-grid">
          <div class="field" :class="{ invalid: formErrors.api_key_location }">
            <label class="field-label" for="config-key-location">{{ $t('dashboard.form.keyLocation') }}</label>
            <select id="config-key-location" v-model="configForm.api_key_location" class="select-input" @change="clearFormError('api_key_location')">
              <option value="header">{{ $t('dashboard.form.keyHeader') }}</option>
              <option value="query">{{ $t('dashboard.form.keyQuery') }}</option>
            </select>
            <p v-if="formErrors.api_key_location" class="field-error" role="alert">{{ formErrors.api_key_location }}</p>
          </div>
          <div class="field" :class="{ invalid: formErrors.api_key_name }">
            <label class="field-label" for="config-key-name">{{ $t('dashboard.form.keyName') }}</label>
            <input
              id="config-key-name"
              v-model="configForm.api_key_name"
              class="text-input"
              type="text"
              :placeholder="llmKeyNamePlaceholder"
              :aria-invalid="formErrors.api_key_name ? 'true' : undefined"
              @input="clearFormError('api_key_name')"
              @blur="validateField('api_key_name')"
            />
            <p v-if="formErrors.api_key_name" class="field-error" role="alert">{{ formErrors.api_key_name }}</p>
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="config-extra-headers">
            <span class="label-with-help">
              {{ $t('dashboard.form.extraHeaders') }}
              <span class="help-icon" tabindex="0" :title="$t('dashboard.form.extraHeadersHelpText')" :aria-label="$t('dashboard.form.extraHeadersHelpText')">
                <CircleHelp :size="14" />
              </span>
            </span>
          </label>
          <textarea
            id="config-extra-headers"
            v-model="configForm.extra_headers"
            class="text-input textarea-input"
            rows="3"
            :placeholder="$t('dashboard.form.extraHeadersPlaceholder')"
          ></textarea>
        </div>
      </form>

      <template #footer>
        <div class="dialog-footer">
          <button class="btn btn-ghost" type="button" @click="dialogVisible = false">{{ $t('dashboard.form.cancel') }}</button>
          <button class="btn btn-primary" type="button" :disabled="formLoading" @click="submitForm">
            <LoaderCircle v-if="formLoading" class="spin" :size="16" />
            <span>{{ $t('dashboard.form.confirm') }}</span>
          </button>
        </div>
      </template>
    </AppModal>

    <KeyManager
      v-if="keyManagerVisible"
      v-model="keyManagerVisible"
      :config-id="selectedConfig.id"
      :config-name="selectedConfig.name"
    />

    <ModelList
      v-if="modelDialogVisible"
      v-model="modelDialogVisible"
      :config-id="selectedModelConfig.id"
      :config-name="selectedModelConfig.name"
    />

    <OAuthAccounts
      v-if="oauthManagerVisible"
      v-model="oauthManagerVisible"
      :config="selectedOAuthConfig"
    />
  </div>
</template>

<script setup>
import { ref, onMounted, reactive, computed, watch, defineAsyncComponent } from 'vue'
import { t } from '../i18n'
import {
  Activity,
  AlertTriangle,
  Boxes,
  CircleHelp,
  Copy,
  Cpu,
  KeyRound,
  LoaderCircle,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from '@lucide/vue'
import {
  getAllConfigs,
  createProxyConfig,
  updateProxyConfig,
  deleteProxyConfig,
  getAppConfig,
  getOAuthCredentials,
  updateConfigStatus,
} from '../api'
import { confirmDialog, toast, toastApiError } from '../ui/feedback'
import AppModal from '../components/AppModal.vue'

const KeyManager = defineAsyncComponent(() => import('../components/KeyManager.vue'))
const ModelList = defineAsyncComponent(() => import('../components/ModelList.vue'))
const OAuthAccounts = defineAsyncComponent(() => import('../components/OAuthAccounts.vue'))


const configs = ref([])
const loading = ref(true)
const loadError = ref(false)
const statusBusyIds = reactive(new Set())
const searchQuery = ref('')
const typeFilter = ref('ALL')

const dialogMode = ref('create')
const editingConfigId = ref(null)

const isEditMode = computed(() => dialogMode.value === 'edit')
const dialogTitle = computed(() => (isEditMode.value ? t('dashboard.editTitle') : t('dashboard.createTitle')))
const isPresetGeneric = computed(
  () => configForm.config_type === 'GENERIC' && ['elevenlabs', 'elevenlabs_mcp'].includes(configForm.api_format),
)

const llmKeyNamePlaceholder = computed(() =>
  configForm.config_type === 'LLM'
    ? t('dashboard.form.keyNamePlaceholderOptional')
    : t('dashboard.form.keyNamePlaceholder'),
)

const dialogVisible = ref(false)
const formLoading = ref(false)

const initialFormState = {
  config_type: 'GENERIC',
  name: '',
  slug: '',
  is_active: true,
  method: 'GET',
  api_format: 'generic',
  output_format: 'none',
  target_url: '',
  target_base_url: '',
  api_key_location: 'header',
  api_key_name: '',
  extra_headers: '',
  hide_agent_tools: false,
}
const configForm = reactive({ ...initialFormState })
const formErrors = reactive({})

const typeOptions = computed(() => [
  { value: 'GENERIC', label: t('dashboard.form.genericApi'), hint: t('dashboard.form.genericHint'), icon: PlugZap },
  { value: 'LLM', label: t('dashboard.form.llmApi'), hint: t('dashboard.form.llmHint'), icon: Cpu },
  { value: 'SEARCH', label: t('dashboard.form.searchApi'), hint: t('dashboard.form.searchHint'), icon: Search },
])

const stats = computed(() => {
  let keys = 0
  let activeKeys = 0
  let active = 0
  for (const cfg of configs.value) {
    if (cfg.is_active) active++
    for (const key of cfg.api_keys || []) {
      keys++
      if (key.is_active) activeKeys++
    }
  }
  return { total: configs.value.length, active, keys, activeKeys }
})

const typeCounts = computed(() => {
  const counts = { ALL: configs.value.length, GENERIC: 0, LLM: 0, SEARCH: 0 }
  for (const cfg of configs.value) {
    const key = (cfg.config_type || '').toUpperCase()
    if (key in counts) counts[key]++
  }
  return counts
})

const typeFilters = computed(() => [
  { value: 'ALL', label: t('dashboard.filters.all'), count: typeCounts.value.ALL },
  { value: 'LLM', label: t('dashboard.filters.llm'), count: typeCounts.value.LLM },
  { value: 'GENERIC', label: t('dashboard.filters.generic'), count: typeCounts.value.GENERIC },
  { value: 'SEARCH', label: t('dashboard.filters.search'), count: typeCounts.value.SEARCH },
])

const hasActiveFilters = computed(() => searchQuery.value.trim() !== '' || typeFilter.value !== 'ALL')

const filteredConfigs = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return configs.value.filter((cfg) => {
    if (typeFilter.value !== 'ALL' && (cfg.config_type || '').toUpperCase() !== typeFilter.value) return false
    if (!query) return true
    return [cfg.name, cfg.slug, cfg.config_type, cfg.api_format, targetOf(cfg)]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query))
  })
})

const clearFilters = () => {
  searchQuery.value = ''
  typeFilter.value = 'ALL'
}

const targetOf = (row) => {
  if (!row) return ''
  return row.config_type === 'LLM' || row.config_type === 'SEARCH' ? row.target_base_url : row.target_url
}

const typeIcon = (type) => {
  if (type === 'LLM') return Cpu
  if (type === 'SEARCH') return Search
  return PlugZap
}
const typeClass = (type) => {
  if (type === 'LLM') return 'llm'
  if (type === 'SEARCH') return 'search'
  return 'generic'
}
const typeBadgeClass = (type) => {
  if (type === 'LLM') return 'accent'
  if (type === 'SEARCH') return 'cyan'
  return ''
}

watch(
  () => configForm.config_type,
  (type) => {
    if (type === 'SEARCH') {
      if (!configForm.api_format || !['tavily', 'brave', 'serper', 'google_cse'].includes(configForm.api_format)) {
        configForm.api_format = 'tavily'
      }
      if (!configForm.target_base_url) configForm.target_base_url = 'https://api.tavily.com'
    } else if (type === 'LLM') {
      if (!['openai_compatible', 'gemini_native', 'anthropic_native'].includes(configForm.api_format)) {
        configForm.api_format = 'openai_compatible'
      }
    } else if (type === 'GENERIC') {
      if (!['generic', 'elevenlabs', 'elevenlabs_mcp'].includes(configForm.api_format)) {
        configForm.api_format = 'generic'
      }
      if (configForm.api_format === 'elevenlabs' && !configForm.target_url) {
        configForm.target_url = 'https://api.elevenlabs.io'
      }
      if (configForm.api_format === 'elevenlabs_mcp' && !configForm.target_url) {
        configForm.target_url = 'https://api.elevenlabs.io/v1/mcp'
      }
    }
  },
)

watch(
  () => configForm.api_format,
  (format) => {
    if (configForm.config_type !== 'GENERIC') return
    if (format === 'elevenlabs' && !configForm.target_url) configForm.target_url = 'https://api.elevenlabs.io'
    if (format === 'elevenlabs_mcp' && !configForm.target_url) configForm.target_url = 'https://api.elevenlabs.io/v1/mcp'
  },
)

function fieldError(field) {
  switch (field) {
    case 'config_type':
      return configForm.config_type ? '' : t('dashboard.form.validation.type')
    case 'name':
      return configForm.name.trim() ? '' : t('dashboard.form.validation.name')
    case 'slug':
      return configForm.slug.trim() ? '' : t('dashboard.form.validation.slug')
    case 'method':
      return configForm.config_type === 'GENERIC' && !isPresetGeneric.value && !configForm.method
        ? t('dashboard.form.validation.method')
        : ''
    case 'target_url':
      return configForm.config_type === 'GENERIC' && !configForm.target_url.trim()
        ? t('dashboard.form.validation.targetUrl')
        : ''
    case 'target_base_url':
      return (configForm.config_type === 'LLM' || configForm.config_type === 'SEARCH') && !configForm.target_base_url.trim()
        ? t('dashboard.form.validation.targetBaseUrl')
        : ''
    case 'api_key_location':
      return configForm.config_type === 'GENERIC' && !isPresetGeneric.value && !configForm.api_key_location
        ? t('dashboard.form.validation.keyLocation')
        : ''
    case 'api_key_name':
      return configForm.config_type === 'GENERIC' && !isPresetGeneric.value && !configForm.api_key_name.trim()
        ? t('dashboard.form.validation.keyName')
        : ''
    default:
      return ''
  }
}

const FORM_FIELDS = [
  'config_type',
  'name',
  'slug',
  'method',
  'target_url',
  'target_base_url',
  'api_key_location',
  'api_key_name',
]

function validateField(field) {
  const message = fieldError(field)
  if (message) formErrors[field] = message
  else delete formErrors[field]
  return !message
}

function validateForm() {
  let valid = true
  for (const field of FORM_FIELDS) {
    if (!validateField(field)) valid = false
  }
  return valid
}

function clearFormError(field) {
  if (formErrors[field]) delete formErrors[field]
}

function clearFormErrors() {
  for (const key of Object.keys(formErrors)) delete formErrors[key]
}

function selectType(value) {
  if (isEditMode.value) return
  configForm.config_type = value
  clearFormErrors()
}

const keyManagerVisible = ref(false)
const selectedConfig = ref(null)
const openKeyManager = (row) => {
  selectedConfig.value = row
  keyManagerVisible.value = true
}

const modelDialogVisible = ref(false)
const selectedModelConfig = ref(null)
const openModelList = (row) => {
  selectedModelConfig.value = row
  modelDialogVisible.value = true
}

const oauthManagerVisible = ref(false)
const selectedOAuthConfig = ref(null)
const openOAuthManager = (row) => {
  if (!supportsOAuthMcp.value) return
  selectedOAuthConfig.value = row
  oauthManagerVisible.value = true
}

const appConfig = ref({ proxy_public_base_url: '', oauth_mcp: false })
const supportsOAuthMcp = computed(() => appConfig.value?.oauth_mcp === true)

const stripOAuthQueryParams = () => {
  const url = new URL(window.location.href)
  url.searchParams.delete('oauth')
  url.searchParams.delete('credential')
  url.searchParams.delete('config_id')
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
}

const resolveOAuthConfig = async (params) => {
  const oauthConfigs = configs.value.filter((cfg) => cfg.api_format === 'elevenlabs_mcp')
  if (oauthConfigs.length === 0) return null
  const configId = Number(params.get('config_id'))
  if (Number.isInteger(configId) && configId > 0) {
    const matched = oauthConfigs.find((cfg) => Number(cfg.id) === configId)
    if (matched) return matched
  }
  const credentialId = Number(params.get('credential'))
  if (Number.isInteger(credentialId) && credentialId > 0) {
    for (const cfg of oauthConfigs) {
      try {
        const response = await getOAuthCredentials(cfg.slug, { skipErrorToast: true })
        if ((response.data?.credentials || []).some((item) => Number(item.id) === credentialId)) {
          return cfg
        }
      } catch {
        /* try the next OAuth config */
      }
    }
  }
  return oauthConfigs[0]
}

const fetchConfigs = async () => {
  try {
    loading.value = true
    loadError.value = false
    const response = await getAllConfigs()
    configs.value = response.data
    const params = new URLSearchParams(window.location.search)
    const hasOAuthReturn = params.has('oauth') || params.has('credential') || params.has('config_id')
    if (params.get('oauth') === 'success') {
      const oauthConfig = await resolveOAuthConfig(params)
      toast.success(t('oauth.success'))
      if (oauthConfig && supportsOAuthMcp.value) openOAuthManager(oauthConfig)
    }
    if (hasOAuthReturn) stripOAuthQueryParams()
  } catch (error) {
    loadError.value = true
    toastApiError(error, t('dashboard.messages.loadFailed'))
  } finally {
    loading.value = false
  }
}

const openCreateDialog = () => {
  resetForm()
  dialogVisible.value = true
}

const resetForm = () => {
  dialogMode.value = 'create'
  editingConfigId.value = null
  Object.assign(configForm, initialFormState)
  clearFormErrors()
}

const submitForm = async () => {
  if (!validateForm()) return
  formLoading.value = true
  try {
    const isElevenLabsApi = configForm.config_type === 'GENERIC' && configForm.api_format === 'elevenlabs'
    const isElevenLabsOAuth = configForm.config_type === 'GENERIC' && configForm.api_format === 'elevenlabs_mcp'
    const payload = {
      name: configForm.name,
      slug: configForm.slug,
      config_type: configForm.config_type,
      is_active: configForm.is_active !== false,
      method: configForm.config_type === 'GENERIC' && !isElevenLabsApi && !isElevenLabsOAuth ? configForm.method : null,
      target_url: configForm.config_type === 'GENERIC' ? configForm.target_url : null,
      api_key_location:
        configForm.config_type === 'SEARCH'
          ? 'header'
          : isElevenLabsApi
            ? 'header'
            : isElevenLabsOAuth
              ? null
              : configForm.api_key_location,
      api_key_name:
        configForm.config_type === 'SEARCH'
          ? 'Authorization'
          : isElevenLabsApi
            ? 'xi-api-key'
            : isElevenLabsOAuth
              ? null
              : configForm.api_key_name,
      extra_headers: configForm.extra_headers || null,
      api_format:
        configForm.config_type === 'GENERIC'
          ? isElevenLabsApi
            ? 'elevenlabs'
            : isElevenLabsOAuth
              ? 'elevenlabs_mcp'
              : null
          : configForm.config_type === 'LLM' || configForm.config_type === 'SEARCH'
            ? configForm.api_format
            : null,
      output_format: configForm.config_type === 'LLM' ? configForm.output_format : null,
      target_base_url:
        configForm.config_type === 'LLM' || configForm.config_type === 'SEARCH' ? configForm.target_base_url : null,
      hide_agent_tools: isElevenLabsOAuth ? !!configForm.hide_agent_tools : false,
    }

    if (isEditMode.value) {
      await updateProxyConfig(editingConfigId.value, payload)
      toast.success(t('dashboard.messages.updateSuccess'))
    } else {
      await createProxyConfig(payload)
      toast.success(t('dashboard.messages.createSuccess'))
    }
    dialogVisible.value = false
    await fetchConfigs()
  } catch (error) {
    toastApiError(error, isEditMode.value ? t('dashboard.messages.updateFailed') : t('dashboard.messages.createFailed'))
  } finally {
    formLoading.value = false
  }
}

const handleEdit = (row) => {
  dialogMode.value = 'edit'
  editingConfigId.value = row.id
  clearFormErrors()
  Object.assign(configForm, initialFormState, {
    config_type: row.config_type,
    name: row.name,
    slug: row.slug,
    is_active: row.is_active,
    method: row.method || 'GET',
    api_format: row.api_format || (row.config_type === 'GENERIC' ? 'generic' : 'openai_compatible'),
    output_format: row.output_format || 'none',
    target_url: row.target_url || '',
    target_base_url: row.target_base_url || '',
    api_key_location: row.api_key_location || 'header',
    api_key_name: row.api_key_name || '',
    extra_headers: row.extra_headers || '',
    hide_agent_tools: !!row.hide_agent_tools,
  })
  if (configForm.config_type === 'GENERIC') {
    if (!['elevenlabs', 'elevenlabs_mcp'].includes(configForm.api_format)) configForm.api_format = 'generic'
  }
  if (configForm.config_type === 'GENERIC' && configForm.api_format === 'elevenlabs' && !configForm.target_url) {
    configForm.target_url = 'https://api.elevenlabs.io'
  }
  if (configForm.config_type === 'GENERIC' && configForm.api_format === 'elevenlabs_mcp' && !configForm.target_url) {
    configForm.target_url = 'https://api.elevenlabs.io/v1/mcp'
  }
  dialogVisible.value = true
}

const fetchAppConfig = async () => {
  try {
    const response = await getAppConfig()
    appConfig.value = response.data
  } catch (error) {
    toastApiError(error, t('dashboard.messages.appConfigFailed'))
  }
}

const handleStatusChange = async (row) => {
  if (statusBusyIds.has(row.id)) return
  statusBusyIds.add(row.id)
  try {
    const newStatus = !row.is_active
    const ok = await confirmDialog({
      title: row.name,
      message: newStatus ? t('dashboard.enableConfirm') : t('dashboard.disableConfirm'),
      confirmText: newStatus ? t('dashboard.statusActive') : t('dashboard.statusPaused'),
      cancelText: t('common.cancel'),
      danger: !newStatus,
    })
    if (!ok) return
    await updateConfigStatus(row.id, newStatus)
    row.is_active = newStatus
    toast.success(t('dashboard.messages.statusUpdateSuccess'))
  } catch (error) {
    toastApiError(error, t('dashboard.messages.statusUpdateFailed'))
  } finally {
    statusBusyIds.delete(row.id)
  }
}

const handleDelete = async (row) => {
  const ok = await confirmDialog({
    title: t('dashboard.deleteTitle'),
    message: t('dashboard.deleteConfirm', { name: row.name }),
    confirmText: t('dashboard.delete'),
    cancelText: t('common.cancel'),
    danger: true,
  })
  if (!ok) return
  try {
    await deleteProxyConfig(row.id)
    toast.success(t('dashboard.messages.deleteSuccess'))
    await fetchConfigs()
  } catch (error) {
    toastApiError(error, t('dashboard.messages.deleteFailed'))
  }
}

const copyText = async (text) => {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text)
    return
  }
  const textArea = document.createElement('textarea')
  textArea.value = text
  textArea.style.top = '0'
  textArea.style.left = '0'
  textArea.style.position = 'fixed'
  textArea.style.opacity = '0'
  document.body.appendChild(textArea)
  textArea.focus()
  textArea.select()
  const successful = document.execCommand('copy')
  document.body.removeChild(textArea)
  if (!successful) throw new Error('copy failed')
}

const handleCopy = async (row) => {
  if (!appConfig.value.proxy_public_base_url) {
    toast.error(t('dashboard.messages.copyBaseUrlMissing'))
    return
  }
  const baseUrl = appConfig.value.proxy_public_base_url.replace(/\/$/, '')
  let proxyUrl = ''
  if (row.config_type === 'GENERIC') proxyUrl = `${baseUrl}/proxy/${row.slug}`
  else if (row.config_type === 'SEARCH') proxyUrl = `${baseUrl}/search/${row.slug}`
  else if (row.config_type === 'LLM') proxyUrl = `${baseUrl}/llm/${row.slug}`
  if (!proxyUrl) {
    toast.error(t('dashboard.messages.copyFailed'))
    return
  }
  try {
    await copyText(proxyUrl)
    toast.success({ message: t('dashboard.messages.copySuccess', { url: proxyUrl }), duration: 2000 })
  } catch (error) {
    toastApiError(error, t('dashboard.messages.copyFailed'))
  }
}

onMounted(async () => {
  await fetchAppConfig()
  await fetchConfigs()
})
</script>

<style scoped>
.services-panel {
  overflow: hidden;
}
.service-list {
  display: flex;
  flex-direction: column;
}
.service-row {
  display: grid;
  grid-template-columns: minmax(210px, 1.45fr) 96px minmax(150px, 1.2fr) 80px 128px auto;
  align-items: center;
  gap: 14px;
  min-height: 70px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border);
}
.service-row:last-child {
  border-bottom: 0;
}
.service-row:not(.service-row-head):hover {
  background: var(--bg-hover);
}
.service-row-head {
  min-height: 38px;
  padding-top: 0;
  padding-bottom: 0;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  background: color-mix(in srgb, var(--bg-elevated) 50%, transparent);
}
.align-right {
  text-align: right;
}
.service-main {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.service-avatar {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text-secondary);
}
.service-avatar.llm {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 24%, transparent);
  color: var(--accent-text);
}
.service-avatar.search {
  background: color-mix(in srgb, var(--cyan) 10%, transparent);
  border-color: color-mix(in srgb, var(--cyan) 24%, transparent);
  color: var(--cyan);
}
.service-text {
  min-width: 0;
}
.service-name {
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.service-slug {
  margin-top: 2px;
  color: var(--text-muted);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.service-target {
  min-width: 0;
  color: var(--text-secondary);
  font-size: 11.5px;
}
.service-target span {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.service-keys {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.service-keys svg {
  color: var(--text-muted);
}
.service-status {
  display: flex;
  align-items: center;
  gap: 8px;
}
.status-text {
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.service-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
.refresh-btn {
  border: 1px solid var(--border);
  background: var(--bg-panel);
}
.full-width {
  width: 100%;
}
.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.type-picker {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}
.type-option {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 58px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-input);
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
}
.type-option:hover:not(:disabled) {
  border-color: var(--border-strong);
  color: var(--text);
}
.type-option.active {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  color: var(--text);
}
.type-option:disabled {
  cursor: default;
  opacity: 0.72;
}
.type-option-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 9px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}
.type-option.active .type-option-icon {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent-text);
}
.type-option-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.type-option-text strong {
  font-size: 12px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.type-option-text small {
  margin-top: 2px;
  color: var(--text-muted);
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.switch-field {
  display: flex;
  align-items: flex-start;
  gap: 11px;
}
.form-help {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
  padding-top: 2px;
}
.label-with-help {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.help-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  cursor: help;
  border-radius: 50%;
}
.help-icon:hover {
  color: var(--accent-text);
}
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
  font-size: 17px;
  font-weight: 680;
  letter-spacing: -0.02em;
}
.dialog-heading-sub {
  margin-top: 2px;
  color: var(--text-muted);
  font-size: 12px;
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
}

@media (max-width: 1330px) {
  .service-row {
    grid-template-columns: minmax(160px, 1.3fr) 80px minmax(110px, 1fr) 62px 108px auto;
    gap: 10px;
    padding: 12px 15px;
  }
  .status-text {
    display: none;
  }
}

@media (max-width: 920px) {
  .service-row-head {
    display: none;
  }
  .service-row {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'main status'
      'target target'
      'meta actions';
    gap: 8px 10px;
    padding: 15px;
    align-items: center;
    position: relative;
  }
  .service-main {
    grid-area: main;
  }
  .service-status {
    grid-area: status;
  }
  .service-type {
    grid-area: meta;
    justify-self: start;
  }
  .service-target {
    grid-area: target;
    padding: 7px 9px;
    border-radius: 8px;
    background: var(--bg-hover);
    font-size: 11px;
  }
  .service-keys {
    grid-area: meta;
    margin-left: 86px;
    width: max-content;
  }
  .service-actions {
    grid-area: actions;
  }
  .service-type,
  .service-keys {
    align-self: center;
  }
}

@media (max-width: 560px) {
  .form-grid {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .type-picker {
    grid-template-columns: 1fr;
  }
  .type-option {
    min-height: 54px;
  }
}

@media (max-width: 520px) {
  .service-row {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'main status'
      'target target'
      'meta meta'
      'actions actions';
    gap: 8px 10px;
    padding: 13px 12px;
  }
  .service-actions {
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: 4px;
  }
}
</style>
