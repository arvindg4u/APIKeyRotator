<template>
  <div class="page status-page">
    <header class="page-header">
      <div>
        <h1 class="page-title">{{ $t('status.title') }}</h1>
        <p class="page-subtitle">{{ $t('status.subtitle') }}</p>
      </div>
      <div class="page-actions status-actions">
        <span class="live-pill" :class="{ online: connected }">
          <span class="live-dot"></span>
          {{ connected ? $t('status.connected') : $t('status.disconnected') }}
        </span>
        <div class="auto-refresh">
          <span id="auto-refresh-label">{{ $t('status.refresh') }}</span>
          <button
            class="switch small"
            type="button"
            role="switch"
            :aria-checked="autoRefresh"
            :class="{ on: autoRefresh }"
            :aria-labelledby="'auto-refresh-label'"
            @click="autoRefresh = !autoRefresh"
          >
            <span></span>
          </button>
        </div>
        <button class="btn btn-ghost" type="button" @click="refreshCurrent">
          <RefreshCw :size="15" />
          <span>{{ $t('status.refreshNow') }}</span>
        </button>
      </div>
    </header>

    <div class="segmented status-tabs" role="tablist" :aria-label="$t('status.sectionsLabel')">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab.id"
        :class="{ active: activeTab === tab.id }"
        @click="activeTab = tab.id"
      >
        <component :is="tab.icon" :size="15" />
        {{ tab.label }}
      </button>
    </div>

    <section v-if="activeTab === 'overview'" class="tab-panel" role="tabpanel">
      <div v-if="loading.overview && !overview" class="overview-skeleton">
        <div class="panel skeleton-block"></div>
        <div class="stat-grid">
          <div v-for="n in 4" :key="n" class="panel skeleton-block small"></div>
        </div>
      </div>
      <div v-else-if="overviewError && !overview" class="panel error-panel status-error-panel" role="alert">
        <AlertTriangle :size="18" />
        <div>
          <div class="error-title">{{ $t('status.errors.overviewTitle') }}</div>
          <div class="error-text">{{ $t('status.errors.overviewHint') }}</div>
          <button class="btn btn-ghost btn-compact" type="button" @click="loadOverview(true)">
            <RefreshCw :size="14" /> {{ $t('common.retry') }}
          </button>
        </div>
      </div>
      <template v-else>
        <div v-if="overviewError" class="inline-error" role="alert">
          <AlertTriangle :size="15" />
          <span>{{ $t('status.errors.staleBanner') }}</span>
          <button class="btn btn-ghost btn-compact" type="button" @click="loadOverview(true)">
            <RefreshCw :size="13" /> {{ $t('common.retry') }}
          </button>
        </div>
        <div class="panel system-banner">
          <div class="system-banner-main">
            <span class="badge system-badge" :class="overview?.status === 'ok' ? 'success' : 'warning'">
              <span class="dot"></span> {{ overview?.status || $t('status.unknown') }}
            </span>
            <div class="system-banner-title">
              {{ overview?.status === 'ok' ? $t('status.operational') : $t('status.unknown') }}
            </div>
            <div class="system-banner-meta">
              <span><Clock :size="13" /> {{ $t('status.uptime', { uptime: formatUptime(overview?.uptime_seconds) }) }}</span>
              <span v-if="overview?.version"><Layers3 :size="13" /> {{ $t('status.versionLabel', { version: overview.version }) }}</span>
              <span v-if="overview?.go_version"><Cpu :size="13" /> {{ $t('status.runtimeLabel', { version: overview.go_version }) }}</span>
            </div>
          </div>
          <div class="system-banner-facts">
            <div class="fact">
              <span class="fact-label">{{ $t('status.field.cache') }}</span>
              <span class="fact-value">{{ overview?.cache_type || '-' }}</span>
            </div>
            <div class="fact">
              <span class="fact-label">{{ $t('status.field.database') }}</span>
              <span class="fact-value">{{ overview?.db_type || '-' }}</span>
            </div>
            <div class="fact">
              <span class="fact-label">{{ $t('status.field.egress') }}</span>
              <span class="fact-value">{{ overview?.egress_enabled ? $t('status.enabled') : $t('status.disabled') }}</span>
            </div>
          </div>
        </div>

        <div class="stat-grid overview-stats">
          <article class="stat-card">
            <div class="stat-icon"><Server :size="18" /></div>
            <div>
              <div class="stat-label">{{ $t('status.field.configs') }}</div>
              <div class="stat-value">{{ overview?.active_configs ?? '-' }}<span class="value-sub"> / {{ overview?.configs ?? '-' }}</span></div>
            </div>
          </article>
          <article class="stat-card">
            <div class="stat-icon cyan"><KeyRound :size="18" /></div>
            <div>
              <div class="stat-label">{{ $t('status.field.keys') }}</div>
              <div class="stat-value">{{ overview?.active_keys ?? '-' }}<span class="value-sub"> / {{ overview?.keys ?? '-' }}</span></div>
            </div>
          </article>
          <article class="stat-card">
            <div class="stat-icon warning"><Pause :size="18" /></div>
            <div>
              <div class="stat-label">{{ $t('status.field.coolingKeys') }}</div>
              <div class="stat-value">{{ overview?.cooling_keys ?? 0 }}</div>
            </div>
          </article>
          <article class="stat-card">
            <div class="stat-icon success"><Activity :size="18" /></div>
            <div>
              <div class="stat-label">{{ $t('status.field.requests') }}</div>
              <div class="stat-value">{{ overview?.total_requests ?? 0 }}</div>
            </div>
          </article>
        </div>

        <div class="panel">
          <div class="panel-header status-panel-header">
            <h2 class="panel-title"><Boxes :size="16" /> {{ $t('status.perConfig.title') }}</h2>
            <button
              class="btn btn-ghost btn-compact"
              type="button"
              :disabled="(overview?.cooling_keys || 0) === 0 || clearingAll"
              @click="handleClearAllCooldowns"
            >
              <LoaderCircle v-if="clearingAll" class="spin" :size="14" />
              <TimerReset v-else :size="14" />
              <span>{{ clearingAll ? $t('status.perConfig.clearing') : $t('status.perConfig.clearAllCooling') }}</span>
            </button>
          </div>
          <div v-if="!(overview?.per_config || []).length" class="empty-state">
            <div class="empty-icon"><Server :size="20" /></div>
            <div class="empty-title">{{ $t('status.perConfig.emptyTitle') }}</div>
            <div class="empty-hint">{{ $t('status.perConfig.emptyHint') }}</div>
          </div>
          <div v-else class="status-list">
            <div class="status-row status-row-head" aria-hidden="true">
              <div>{{ $t('status.perConfig.name') }}</div>
              <div>{{ $t('status.perConfig.type') }}</div>
              <div>{{ $t('status.perConfig.active') }}</div>
              <div>{{ $t('status.perConfig.keys') }}</div>
              <div>{{ $t('status.perConfig.coolingKeys') }}</div>
              <div class="align-right">{{ $t('status.perConfig.actions') }}</div>
            </div>
            <div v-for="row in overview.per_config" :key="row.id" class="status-row">
              <div class="status-service">
                <span class="service-name">{{ row.name }}</span>
                <span class="service-slug mono">{{ row.slug }}</span>
              </div>
              <div><span class="badge" :class="typeBadge(row.type)">{{ row.type }}</span></div>
              <div>
                <span class="badge" :class="row.active ? 'success' : ''"><span class="dot"></span>{{ row.active ? $t('status.yes') : $t('status.no') }}</span>
              </div>
              <div class="num" :data-label="$t('status.perConfig.keys')">{{ row.active_keys }}<span class="muted"> / {{ row.keys }}</span></div>
              <div :data-label="$t('status.perConfig.coolingKeys')">
                <span class="badge" :class="row.cooling_keys > 0 ? 'warning' : ''">{{ row.cooling_keys }}</span>
              </div>
              <div class="status-row-actions">
                <button
                  class="btn btn-ghost btn-compact status-clear-btn"
                  type="button"
                  :disabled="row.cooling_keys === 0 || clearingConfigId === row.id || clearingAll"
                  :title="$t('status.perConfig.clearCoolingAria', { name: row.name })"
                  :aria-label="$t('status.perConfig.clearCoolingAria', { name: row.name })"
                  @click="handleClearCooldowns(row)"
                >
                  <LoaderCircle v-if="clearingConfigId === row.id" class="spin" :size="13" />
                  <TimerReset v-else :size="13" />
                  <span>{{ clearingConfigId === row.id ? $t('status.perConfig.clearing') : $t('status.perConfig.clearCooling') }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>
    </section>

    <section v-if="activeTab === 'traffic'" class="tab-panel" role="tabpanel">
      <div v-if="loading.traffic && !traffic" class="overview-skeleton">
        <div class="stat-grid">
          <div v-for="n in 5" :key="n" class="panel skeleton-block small"></div>
        </div>
        <div class="panel skeleton-block"></div>
      </div>
      <div v-else-if="trafficError && !traffic" class="panel error-panel status-error-panel" role="alert">
        <AlertTriangle :size="18" />
        <div>
          <div class="error-title">{{ $t('status.errors.trafficTitle') }}</div>
          <div class="error-text">{{ $t('status.errors.trafficHint') }}</div>
          <button class="btn btn-ghost btn-compact" type="button" @click="loadTraffic">
            <RefreshCw :size="14" /> {{ $t('common.retry') }}
          </button>
        </div>
      </div>
      <template v-else>
        <div v-if="trafficError" class="inline-error" role="alert">
          <AlertTriangle :size="15" />
          <span>{{ $t('status.errors.staleBanner') }}</span>
          <button class="btn btn-ghost btn-compact" type="button" @click="loadTraffic">
            <RefreshCw :size="13" /> {{ $t('common.retry') }}
          </button>
        </div>
        <div class="stat-grid traffic-stats">
          <article class="stat-card">
            <div class="stat-icon"><Activity :size="18" /></div>
            <div><div class="stat-label">{{ $t('status.traffic.requests') }}</div><div class="stat-value">{{ stats.requests }}</div></div>
          </article>
          <article class="stat-card">
            <div class="stat-icon warning"><AlertTriangle :size="18" /></div>
            <div><div class="stat-label">{{ $t('status.traffic.rateLimited') }}</div><div class="stat-value">{{ stats.rateLimited }}</div></div>
          </article>
          <article class="stat-card">
            <div class="stat-icon"><CircleAlert :size="18" /></div>
            <div><div class="stat-label">{{ $t('status.traffic.clientErrors') }}</div><div class="stat-value">{{ stats.clientErrors }}</div></div>
          </article>
          <article class="stat-card">
            <div class="stat-icon warning"><CircleX :size="18" /></div>
            <div><div class="stat-label">{{ $t('status.traffic.serverErrors') }}</div><div class="stat-value">{{ stats.serverErrors }}</div></div>
          </article>
          <article class="stat-card">
            <div class="stat-icon success"><Gauge :size="18" /></div>
            <div><div class="stat-label">{{ $t('status.traffic.avgLatency') }}</div><div class="stat-value">{{ stats.avgLatency }}<span class="value-sub"> ms</span></div></div>
          </article>
        </div>

        <div class="panel chart-panel">
          <div class="panel-header">
            <h2 class="panel-title"><ChartColumn :size="16" /> {{ $t('status.traffic.rpm') }}</h2>
            <span class="muted chart-meta">{{ $t('status.traffic.since', { time: sinceLabel }) }}</span>
          </div>
          <div class="panel-body">
            <div class="rpm-chart" role="img" :aria-label="$t('status.traffic.rpm')">
              <div
                v-for="(bar, i) in rpmBars"
                :key="i"
                class="rpm-bar"
                :class="{ last: bar.last, empty: bar.v === 0 }"
                :style="{ height: Math.max(bar.h, bar.v > 0 ? 4 : 2) + '%' }"
                :title="$t('status.traffic.requestsTooltip', { count: bar.v })"
              ></div>
            </div>
            <div class="chart-axis">
              <span>{{ $t('status.traffic.axis60m') }}</span>
              <span>{{ $t('status.traffic.axis30m') }}</span>
              <span>{{ $t('status.traffic.axisNow') }}</span>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title"><Layers3 :size="16" /> {{ $t('status.traffic.perSlug') }}</h2>
          </div>
          <div v-if="!(traffic?.per_slug || []).length" class="empty-state">
            <div class="empty-icon"><Activity :size="20" /></div>
            <div class="empty-title">{{ $t('status.traffic.emptyTitle') }}</div>
            <div class="empty-hint">{{ $t('status.traffic.emptyHint') }}</div>
          </div>
          <div v-else class="status-list traffic-list">
            <div class="traffic-row traffic-row-head" aria-hidden="true">
              <div>{{ $t('status.traffic.slug') }}</div>
              <div>{{ $t('status.traffic.requests') }}</div>
              <div>{{ $t('status.traffic.rateLimited') }}</div>
              <div>{{ $t('status.traffic.clientErrors') }}</div>
              <div>{{ $t('status.traffic.serverErrors') }}</div>
              <div>{{ $t('status.traffic.latency') }}</div>
            </div>
            <div v-for="row in traffic?.per_slug || []" :key="row.slug" class="traffic-row">
              <div class="mono traffic-slug">{{ row.slug }}</div>
              <div class="num" :data-label="$t('status.traffic.requestsShort')">{{ row.requests }}</div>
              <div class="num" :data-label="$t('status.traffic.rateLimitedShort')" :class="{ 'text-warning': row.rate_limited > 0 }">{{ row.rate_limited }}</div>
              <div class="num" :data-label="$t('status.traffic.clientErrorsShort')" :class="{ 'text-danger': row.client_errors > 0 }">{{ row.client_errors }}</div>
              <div class="num" :data-label="$t('status.traffic.serverErrorsShort')" :class="{ 'text-danger': row.server_errors > 0 }">{{ row.server_errors }}</div>
              <div class="num" :data-label="$t('status.traffic.avgShort')">{{ row.avg_latency_ms }} ms</div>
            </div>
          </div>
        </div>
      </template>
    </section>

    <section v-if="activeTab === 'logs'" class="tab-panel" role="tabpanel">
      <div class="panel logs-panel">
        <div class="logs-toolbar">
          <div class="segmented small-segmented">
            <button type="button" :class="{ active: logView === 'events' }" @click="logView = 'events'">
              <Activity :size="14" /> {{ $t('status.logs.events') }}
            </button>
            <button type="button" :class="{ active: logView === 'logs' }" @click="logView = 'logs'">
              <SquareTerminal :size="14" /> {{ $t('status.logs.appLogs') }}
            </button>
          </div>
          <div class="logs-filters">
            <select v-model="levelFilter" class="select-input select-compact level-select" :aria-label="$t('status.logs.level')">
              <option value="all">{{ $t('status.logs.all') }}</option>
              <option value="info">info</option>
              <option value="warning">warning</option>
              <option value="error">error</option>
            </select>
            <div class="search-box logs-search">
              <Search :size="15" />
              <input v-model="textFilter" type="search" :placeholder="$t('status.logs.filter')" :aria-label="$t('status.logs.filter')" />
            </div>
            <button class="btn btn-ghost btn-compact" type="button" @click="paused = !paused">
              <Play v-if="paused" :size="14" />
              <Pause v-else :size="14" />
              <span>{{ paused ? $t('status.logs.resume') : $t('status.logs.pause') }}</span>
            </button>
            <button class="btn btn-ghost btn-compact" type="button" @click="clearEntries">
              <Trash2 :size="14" />
              <span>{{ $t('status.logs.clear') }}</span>
            </button>
          </div>
        </div>

        <div v-if="logsError" class="inline-error" role="alert">
          <AlertTriangle :size="15" />
          <span>{{ $t('status.errors.staleBanner') }}</span>
          <button class="btn btn-ghost btn-compact" type="button" @click="loadHistory(true)">
            <RefreshCw :size="13" /> {{ $t('common.retry') }}
          </button>
        </div>

        <div v-if="logView === 'events'" class="events-wrap">
          <div v-if="filteredEvents.length === 0" class="empty-state">
            <div class="empty-icon"><Activity :size="20" /></div>
            <div class="empty-title">{{ $t('status.logs.empty') }}</div>
            <div class="empty-hint">{{ $t('status.logs.eventsHint') }}</div>
          </div>
          <template v-else>
            <div class="event-row event-row-head" aria-hidden="true">
              <div>{{ $t('status.logs.time') }}</div>
              <div>{{ $t('status.logs.level') }}</div>
              <div>{{ $t('status.logs.kind') }}</div>
              <div>{{ $t('status.logs.slug') }}</div>
              <div>{{ $t('status.logs.status') }}</div>
              <div>{{ $t('status.logs.latency') }}</div>
              <div>{{ $t('status.logs.message') }}</div>
            </div>
            <div v-for="ev in filteredEvents" :key="ev.id" v-memo="[ev]" class="event-row">
              <div class="mono event-time">{{ ev.timeLabel }}</div>
              <div><span class="badge" :class="levelBadge(ev.level)">{{ ev.level }}</span></div>
              <div class="event-kind">{{ ev.kind }}</div>
              <div class="mono event-slug">{{ ev.slug || '—' }}</div>
              <div class="num" data-label="HTTP">{{ ev.status ?? '—' }}</div>
              <div class="num">{{ ev.latency_ms != null ? ev.latency_ms + ' ms' : '—' }}</div>
              <div class="event-message">{{ ev.message }}</div>
            </div>
          </template>
        </div>

        <div v-else ref="logPanel" class="log-terminal" @scroll.passive="onLogScroll">
          <div v-if="filteredLogs.length === 0" class="log-empty">{{ $t('status.logs.empty') }}</div>
          <div v-for="line in filteredLogs" :key="line.id" v-memo="[line]" class="log-line" :class="'log-' + line.level">
            <span class="log-time">{{ line.timeLabel }}</span>
            <span class="log-level">{{ (line.level || 'info').toUpperCase() }}</span>
            <span class="log-msg">{{ line.message }}</span>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick, shallowRef } from 'vue'
import {
  Activity,
  AlertTriangle,
  Boxes,
  ChartColumn,
  CircleAlert,
  CircleX,
  Clock,
  Cpu,
  Gauge,
  KeyRound,
  Layers3,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  SquareTerminal,
  TimerReset,
  Trash2,
} from '@lucide/vue'
import {
  clearStatusCooldowns,
  getStatusOverview,
  getStatusTraffic,
  getStatusEvents,
  getStatusLogs,
} from '../api'
import { openStatusStream } from '../api/stream'
import { t } from '../i18n'
import { confirmDialog, toast } from '../ui/feedback'


const MAX_EVENTS = 200
const MAX_LOGS = 300
const POLL_MS = 12000
const SCROLL_IDLE_MS = 160
const FLUSH_DELAY_MS = 350

const activeTab = ref('overview')
const autoRefresh = ref(true)
const connected = ref(false)
const overview = ref(null)
const traffic = ref(null)
// Shallow refs avoid deep proxying hundreds of immutable log rows. Updates
// replace the whole array once per batched flush.
const events = shallowRef([])
const logs = shallowRef([])
const paused = ref(false)
const logView = ref('events')
const levelFilter = ref('all')
const textFilter = ref('')
const logPanel = ref(null)
const loading = reactive({ overview: false, traffic: false })
const overviewError = ref(false)
const trafficError = ref(false)
const logsError = ref(false)
const clearingConfigId = ref(null)
const clearingAll = ref(false)

const tabs = computed(() => [
  { id: 'overview', label: t('status.tabs.overview'), icon: Gauge },
  { id: 'traffic', label: t('status.tabs.traffic'), icon: Activity },
  { id: 'logs', label: t('status.tabs.logs'), icon: SquareTerminal },
])

const stats = computed(() => {
  const data = traffic.value
  const classes = data?.status_classes || {}
  return {
    requests: data?.total_requests ?? 0,
    rateLimited: Number(data?.status_counts?.['429'] ?? 0),
    clientErrors: classes['4xx'] ?? 0,
    serverErrors: classes['5xx'] ?? 0,
    avgLatency: data?.avg_latency_ms ?? 0,
  }
})

const sinceLabel = computed(() => (traffic.value?.since ? formatDateTime(traffic.value.since) : '-'))

const rpmBars = computed(() => {
  const series = traffic.value?.requests_per_minute || []
  const max = Math.max(1, ...series)
  return series.map((v, i) => ({
    v,
    h: Math.max(v > 0 ? 4 : 0, Math.round((v / max) * 100)),
    last: i === series.length - 1,
  }))
})

const filteredEvents = computed(() => {
  const lf = levelFilter.value
  const tf = textFilter.value.trim().toLowerCase()
  return events.value.filter((ev) => {
    if (lf !== 'all' && ev.level !== lf) return false
    if (!tf) return true
    return `${ev.message || ''} ${ev.slug || ''} ${ev.path || ''}`.toLowerCase().includes(tf)
  })
})

const filteredLogs = computed(() => {
  const lf = levelFilter.value
  const tf = textFilter.value.trim().toLowerCase()
  return logs.value.filter((line) => {
    if (lf !== 'all' && line.level !== lf) return false
    if (!tf) return true
    return (line.message || '').toLowerCase().includes(tf)
  })
})

let stopStream = null
let pollTimer = null
let flushTimer = null
let scrollIdleTimer = null
let isScrolling = false
let autoScrolling = false
let shouldStickToBottom = true
let historyLoading = false
let historyLoadedAt = 0
let lastOverviewAt = 0
let lastTrafficAt = 0
const pendingEvents = []
const pendingLogs = []

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

function formatTime(value) {
  try {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return String(value || '')
    return timeFormatter.format(date)
  } catch {
    return String(value || '')
  }
}

function formatDateTime(value) {
  try {
    return new Date(value).toLocaleString()
  } catch {
    return String(value || '')
  }
}

function decorateEvent(ev) {
  return { ...ev, timeLabel: formatTime(ev.time) }
}

function decorateLog(line) {
  return { ...line, timeLabel: formatTime(line.time) }
}

function trimQueue(queue, max) {
  if (queue.length > max) queue.splice(0, queue.length - max)
}

function mergeById(current, incoming, max) {
  if (!incoming.length) return current
  const byId = new Map()
  for (const item of current) byId.set(item.id, item)
  for (const item of incoming) {
    if (item && typeof item.id === 'number') byId.set(item.id, item)
  }
  const merged = Array.from(byId.values()).sort((a, b) => {
    const ta = Date.parse(a.time) || 0
    const tb = Date.parse(b.time) || 0
    if (ta !== tb) return ta - tb
    return a.id - b.id
  })
  return merged.length > max ? merged.slice(merged.length - max) : merged
}

function canFlush() {
  return (
    !document.hidden &&
    !isScrolling &&
    !paused.value &&
    (pendingEvents.length > 0 || pendingLogs.length > 0)
  )
}

function flushNow() {
  if (!canFlush()) return
  const batchEvents = pendingEvents.splice(0, pendingEvents.length)
  const batchLogs = pendingLogs.splice(0, pendingLogs.length)
  if (batchEvents.length) events.value = mergeById(events.value, batchEvents, MAX_EVENTS)
  if (batchLogs.length) logs.value = mergeById(logs.value, batchLogs, MAX_LOGS)
}

function scheduleFlush(delay = FLUSH_DELAY_MS) {
  if (flushTimer || !canFlush()) return
  flushTimer = window.setTimeout(() => {
    flushTimer = null
    if (!canFlush()) return
    flushNow()
  }, delay)
}

function queueEvent(ev) {
  if (!ev || typeof ev.id !== 'number') return
  pendingEvents.push(decorateEvent(ev))
  trimQueue(pendingEvents, MAX_EVENTS)
  scheduleFlush()
}

function queueLog(line) {
  if (!line || typeof line.id !== 'number') return
  pendingLogs.push(decorateLog(line))
  trimQueue(pendingLogs, MAX_LOGS)
  scheduleFlush()
}

function onAnyScroll() {
  if (autoScrolling) return
  isScrolling = true
  if (scrollIdleTimer) window.clearTimeout(scrollIdleTimer)
  scrollIdleTimer = window.setTimeout(() => {
    scrollIdleTimer = null
    isScrolling = false
    scheduleFlush(0)
  }, SCROLL_IDLE_MS)
}

async function loadOverview(force = false) {
  if (loading.overview && !force) return
  loading.overview = true
  try {
    const { data } = await getStatusOverview()
    overview.value = data
    overviewError.value = false
    lastOverviewAt = Date.now()
  } catch (e) {
    overviewError.value = true
  } finally {
    loading.overview = false
  }
}

async function handleClearCooldowns(row) {
  const ok = await confirmDialog({
    title: t('status.perConfig.clearCoolingTitle'),
    message: t('status.perConfig.clearConfirm', { name: row.name }),
    confirmText: t('status.perConfig.clearCooling'),
    cancelText: t('common.cancel'),
  })
  if (!ok) return
  clearingConfigId.value = row.id
  try {
    const { data } = await clearStatusCooldowns(row.id)
    toast.success(t('status.perConfig.clearSuccess', { count: data?.cleared ?? 0 }))
    await loadOverview(true)
  } catch (e) {
    toast.error(t('status.perConfig.clearFailed'))
  } finally {
    clearingConfigId.value = null
  }
}

async function handleClearAllCooldowns() {
  if ((overview.value?.cooling_keys ?? 0) <= 0) return
  const ok = await confirmDialog({
    title: t('status.perConfig.clearAllCooling'),
    message: t('status.perConfig.clearAllConfirm'),
    confirmText: t('status.perConfig.clearAllCooling'),
    cancelText: t('common.cancel'),
  })
  if (!ok) return
  clearingAll.value = true
  try {
    const { data } = await clearStatusCooldowns(null)
    toast.success(t('status.perConfig.clearSuccess', { count: data?.cleared ?? 0 }))
    await loadOverview(true)
  } catch (e) {
    toast.error(t('status.perConfig.clearFailed'))
  } finally {
    clearingAll.value = false
  }
}

async function loadTraffic() {
  if (loading.traffic) return
  loading.traffic = true
  try {
    const { data } = await getStatusTraffic()
    traffic.value = data
    trafficError.value = false
    lastTrafficAt = Date.now()
  } catch (e) {
    trafficError.value = true
  } finally {
    loading.traffic = false
  }
}

async function loadHistory(force = false) {
  if (historyLoading) return
  if (!force && historyLoadedAt && Date.now() - historyLoadedAt < 15000) return
  historyLoading = true
  try {
    const [{ data: ev }, { data: lg }] = await Promise.all([getStatusEvents(MAX_EVENTS), getStatusLogs(MAX_LOGS)])
    for (const item of ev?.events || []) pendingEvents.push(decorateEvent(item))
    for (const item of lg?.logs || []) pendingLogs.push(decorateLog(item))
    trimQueue(pendingEvents, MAX_EVENTS)
    trimQueue(pendingLogs, MAX_LOGS)
    historyLoadedAt = Date.now()
    logsError.value = false
    if (canFlush()) flushNow()
    else scheduleFlush(0)
  } catch (e) {
    logsError.value = true
  } finally {
    historyLoading = false
  }
}

function refreshCurrent() {
  if (activeTab.value === 'overview') loadOverview()
  else if (activeTab.value === 'traffic') loadTraffic()
  else loadHistory(true)
}

function startStream() {
  if (stopStream || document.hidden) return
  stopStream = openStatusStream({
    onOpen: () => {
      connected.value = true
      // Fill any events/logs missed while disconnected and pre-populate the cache
      // even when the Logs tab is not open.
      loadHistory(true)
    },
    onError: () => {
      connected.value = false
    },
    onEvent: (ev) => {
      if (paused.value) return
      queueEvent(ev)
    },
    onLog: (line) => {
      if (paused.value) return
      queueLog(line)
    },
  })
}

function stopStreaming() {
  if (stopStream) {
    stopStream()
    stopStream = null
  }
  connected.value = false
}

function stopPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
}

function setupPolling() {
  stopPolling()
  if (!autoRefresh.value || document.hidden) return
  if (activeTab.value === 'overview') {
    pollTimer = window.setInterval(() => loadOverview(), POLL_MS)
  } else if (activeTab.value === 'traffic') {
    pollTimer = window.setInterval(() => loadTraffic(), POLL_MS)
  }
}

function clearEntries() {
  if (logView.value === 'events') {
    events.value = []
    pendingEvents.length = 0
  } else {
    logs.value = []
    pendingLogs.length = 0
  }
}

function handleVisibility() {
  if (document.hidden) {
    stopStreaming()
    stopPolling()
    if (flushTimer) {
      window.clearTimeout(flushTimer)
      flushTimer = null
    }
    return
  }
  if (!paused.value) startStream()
  setupPolling()
  if (activeTab.value === 'overview' && overview.value && Date.now() - lastOverviewAt > 15000) {
    loadOverview()
  } else if (activeTab.value === 'traffic' && traffic.value && Date.now() - lastTrafficAt > 15000) {
    loadTraffic()
  } else if (activeTab.value === 'logs') {
    loadHistory()
  }
  scheduleFlush(0)
}

function onLogScroll() {
  if (autoScrolling) return
  const el = logPanel.value
  if (!el) return
  shouldStickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
}

async function scrollLogsToBottom() {
  if (!shouldStickToBottom) return
  await nextTick()
  const el = logPanel.value
  if (!el || !shouldStickToBottom) return
  autoScrolling = true
  el.scrollTop = el.scrollHeight
  requestAnimationFrame(() => {
    autoScrolling = false
  })
}

watch(autoRefresh, setupPolling)

watch(activeTab, (tab) => {
  setupPolling()
  if (tab === 'overview') {
    if (!overview.value || Date.now() - lastOverviewAt > 15000) loadOverview()
  } else if (tab === 'traffic') {
    if (!traffic.value || Date.now() - lastTrafficAt > 15000) loadTraffic()
  } else if (tab === 'logs') {
    loadHistory()
    shouldStickToBottom = true
  }
})

watch(paused, (isPaused) => {
  if (isPaused) {
    stopStreaming()
    if (flushTimer) {
      window.clearTimeout(flushTimer)
      flushTimer = null
    }
  } else {
    startStream()
    if (activeTab.value === 'logs') loadHistory(true)
    scheduleFlush(0)
  }
})

watch(logView, (view) => {
  if (view === 'logs') {
    shouldStickToBottom = true
    scrollLogsToBottom()
  }
})

watch(
  () => filteredLogs.value.length,
  () => {
    if (paused.value || logView.value !== 'logs') return
    scrollLogsToBottom()
  },
)

onMounted(() => {
  loadOverview()
  startStream()
  setupPolling()
  document.addEventListener('visibilitychange', handleVisibility)
  window.addEventListener('scroll', onAnyScroll, { passive: true, capture: true })
})

onBeforeUnmount(() => {
  stopStreaming()
  stopPolling()
  if (flushTimer) window.clearTimeout(flushTimer)
  if (scrollIdleTimer) window.clearTimeout(scrollIdleTimer)
  document.removeEventListener('visibilitychange', handleVisibility)
  window.removeEventListener('scroll', onAnyScroll, { capture: true })
})

function formatUptime(seconds) {
  if (seconds === undefined || seconds === null) return '-'
  const s = Math.max(0, Math.floor(seconds))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const parts = []
  if (d) parts.push(`${d}d`)
  if (h) parts.push(`${h}h`)
  if (m) parts.push(`${m}m`)
  parts.push(`${sec}s`)
  return parts.join(' ')
}

function levelBadge(level) {
  if (level === 'error') return 'danger'
  if (level === 'warning') return 'warning'
  return 'accent'
}

function typeBadge(type) {
  if (type === 'LLM') return 'accent'
  if (type === 'SEARCH') return 'cyan'
  return ''
}
</script>

<style scoped>
.status-tabs {
  margin-bottom: 18px;
  max-width: 100%;
  overflow-x: auto;
}
.tab-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  animation: panel-in 0.24s ease both;
}
@keyframes panel-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.status-actions {
  gap: 9px;
}
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-panel);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 620;
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--warning);
}
.live-pill.online .live-dot {
  background: var(--success);
  box-shadow: 0 0 0 4px var(--success-soft);
}
.live-pill.online {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 25%, transparent);
  background: var(--success-soft);
}
.auto-refresh {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  padding: 0 4px;
  cursor: pointer;
}
.system-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 22px 24px;
}
.system-badge {
  margin-bottom: 10px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 10px;
}
.system-banner-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.025em;
}
.system-banner-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-top: 9px;
  color: var(--text-secondary);
  font-size: 11.5px;
}
.system-banner-meta span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.system-banner-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(100px, auto));
  gap: 22px;
  padding-left: 24px;
  border-left: 1px solid var(--border);
}
.fact {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.fact-label {
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}
.fact-value {
  color: var(--text);
  font-size: 12.5px;
  font-weight: 620;
  font-family: var(--font-mono);
}
.overview-stats,
.traffic-stats {
  margin-bottom: 0;
}
.overview-stats .stat-card:nth-child(1),
.traffic-stats .stat-card:nth-child(1) {
  grid-column: span 1;
}
.traffic-stats {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
.value-sub {
  color: var(--text-muted);
  font-size: 14px;
  font-weight: 500;
}
.status-list {
  display: flex;
  flex-direction: column;
}
.status-panel-header {
  flex-wrap: wrap;
}
.status-row {
  display: grid;
  grid-template-columns: minmax(150px, 1.6fr) 88px 88px 88px 88px minmax(72px, auto);
  align-items: center;
  gap: 12px;
  min-height: 60px;
  padding: 10px 20px;
  border-bottom: 1px solid var(--border);
}
.status-row-actions {
  display: flex;
  justify-content: flex-end;
}
.status-clear-btn {
  min-height: 32px;
  padding: 0 9px;
  gap: 5px;
  font-size: 11.5px;
}
.align-right {
  text-align: right;
}
.status-row:last-child {
  border-bottom: 0;
  border-radius: 0 0 var(--radius-lg) var(--radius-lg);
}
.status-row:not(.status-row-head):hover {
  background: var(--bg-hover);
}
.status-row-head,
.traffic-row-head,
.event-row-head {
  min-height: 38px;
  padding-top: 0;
  padding-bottom: 0;
  color: var(--text-muted);
  background: color-mix(in srgb, var(--bg-elevated) 50%, transparent);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.085em;
  text-transform: uppercase;
}
.status-service {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.status-service .service-name {
  font-size: 13px;
  font-weight: 640;
}
.service-slug {
  color: var(--text-muted);
  font-size: 11px;
}
.num {
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  font-size: 12.5px;
}
.text-warning {
  color: var(--warning);
}
.text-danger {
  color: var(--danger);
}
.chart-panel .panel-body {
  padding-top: 16px;
  padding-bottom: 13px;
}
.chart-meta {
  font-size: 11px;
}
.rpm-chart {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 150px;
  padding-top: 6px;
  border-bottom: 1px solid var(--border);
}
.rpm-bar {
  flex: 1 1 0;
  min-width: 0;
  border-radius: 4px 4px 1px 1px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--accent-bright) 85%, transparent), var(--accent-soft));
  transition: opacity 0.16s ease;
  opacity: 0.82;
}
.rpm-bar:hover {
  opacity: 1;
}
.rpm-bar.empty {
  background: var(--border);
  opacity: 0.55;
}
.rpm-bar.last {
  background: linear-gradient(180deg, var(--cyan), color-mix(in srgb, var(--cyan) 35%, transparent));
  opacity: 1;
}
.chart-axis {
  display: flex;
  justify-content: space-between;
  margin-top: 7px;
  color: var(--text-muted);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.traffic-row {
  display: grid;
  grid-template-columns: minmax(140px, 1.5fr) 90px 130px 85px 85px 115px;
  align-items: center;
  gap: 12px;
  min-height: 54px;
  padding: 9px 20px;
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
}
.traffic-row:last-child {
  border-bottom: 0;
}
.traffic-row:not(.traffic-row-head):hover {
  background: var(--bg-hover);
}
.traffic-slug {
  color: var(--text);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.logs-panel {
  overflow: hidden;
}
.logs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 15px 18px;
  border-bottom: 1px solid var(--border);
}
.logs-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.small-segmented button {
  min-height: 30px;
  padding: 0 10px;
  font-size: 12px;
}
.level-select {
  width: 128px;
}
.logs-search {
  flex: 0 1 200px;
  min-width: 150px;
}
.logs-search input {
  height: 32px;
}
.btn-compact {
  min-height: 34px;
  padding: 0 11px;
  font-size: 12px;
}
.events-wrap {
  max-height: 580px;
  overflow: auto;
}
.event-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 42px;
  display: grid;
  grid-template-columns: 92px 80px 82px 130px 64px 84px minmax(220px, 1fr);
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 7px 18px;
  border-bottom: 1px solid var(--border);
  font-size: 11.5px;
}
.event-row:last-child {
  border-bottom: 0;
}
.event-row:not(.event-row-head):hover {
  background: var(--bg-hover);
}
.event-time {
  color: var(--text-muted);
  font-size: 11px;
  white-space: nowrap;
}
.event-kind {
  color: var(--text-secondary);
  text-transform: capitalize;
}
.event-slug {
  color: var(--text-secondary);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.event-message {
  color: var(--text);
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.log-terminal {
  height: 540px;
  overflow-y: auto;
  padding: 14px 18px;
  background: #07080b;
  color: #c9d1d9;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.65;
}
html:not(.dark) .log-terminal {
  background: #101218;
  color: #dbe2ea;
}
.log-line {
  content-visibility: auto;
  contain-intrinsic-size: auto 22px;
  display: flex;
  gap: 10px;
  padding: 2px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.045);
  white-space: pre-wrap;
  word-break: break-word;
}
.log-time {
  color: #737c8a;
  flex: none;
  font-size: 10.5px;
  padding-top: 1px;
}
.log-level {
  display: inline-block;
  flex: none;
  width: 58px;
  color: #7dd3fc;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
}
.log-msg {
  color: #d1d5db;
  min-width: 0;
}
.log-error .log-level,
.log-error .log-msg {
  color: #fb7185;
}
.log-warning .log-level,
.log-warning .log-msg {
  color: #fbbf24;
}
.log-empty {
  color: #7b8492;
  font-size: 12px;
}
.overview-skeleton {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.skeleton-block {
  height: 120px;
  background: linear-gradient(90deg, var(--bg-hover) 0%, var(--bg-active) 50%, var(--bg-hover) 100%);
  background-size: 200% 100%;
  animation: shimmer 1.4s linear infinite;
}
.skeleton-block.small {
  height: 108px;
}
@keyframes shimmer {
  from { background-position: 200% 0; }
  to { background-position: -200% 0; }
}

@media (max-width: 1080px) {
  .system-banner {
    align-items: flex-start;
    flex-direction: column;
  }
  .system-banner-facts {
    width: 100%;
    padding-left: 0;
    padding-top: 16px;
    border-left: 0;
    border-top: 1px solid var(--border);
  }
  .traffic-stats {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .event-row {
    grid-template-columns: 84px 78px 78px 110px 56px 76px minmax(180px, 1fr);
  }
}

@media (max-width: 820px) {
  .status-actions {
    width: 100%;
  }
  .auto-refresh {
    margin-left: auto;
  }
  .system-banner {
    padding: 18px;
  }
  .system-banner-facts {
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  .fact-value {
    font-size: 11px;
    word-break: break-word;
  }
  .traffic-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .traffic-stats .stat-card:nth-child(5) {
    grid-column: 1 / -1;
  }
  .status-row-head,
  .traffic-row-head,
  .event-row-head {
    display: none;
  }
  .status-row {
    grid-template-columns: 1fr auto;
    gap: 8px;
    padding: 13px 15px;
  }
  .status-service {
    grid-column: 1 / -1;
  }
  .status-row > :nth-child(2),
  .status-row > :nth-child(3) {
    align-self: center;
  }
  .status-row > :nth-child(4),
  .status-row > :nth-child(5) {
    text-align: right;
  }
  .status-row > :nth-child(4)::before {
    content: attr(data-label) ': ';
    color: var(--text-muted);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .status-row > :nth-child(5)::before {
    content: attr(data-label) ': ';
    color: var(--text-muted);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .status-row > :nth-child(6) {
    grid-column: 1 / -1;
  }
  .status-row-actions {
    justify-content: flex-start;
  }
  .status-clear-btn {
    min-height: 34px;
  }
  .traffic-row {
    grid-template-columns: 1fr auto;
    gap: 5px 12px;
    padding: 12px 15px;
  }
  .traffic-slug {
    grid-column: 1 / -1;
    font-weight: 650;
    font-size: 12.5px;
  }
  .traffic-row > :nth-child(2)::before,
  .traffic-row > :nth-child(3)::before,
  .traffic-row > :nth-child(4)::before,
  .traffic-row > :nth-child(5)::before,
  .traffic-row > :nth-child(6)::before {
    content: attr(data-label) ': ';
    color: var(--text-muted);
  }
  .event-row {
    grid-template-columns: 1fr auto;
    gap: 6px 10px;
    padding: 11px 15px;
    contain-intrinsic-size: auto 96px;
  }
  .event-row > :nth-child(1) {
    grid-column: 1 / -1;
    color: var(--text-muted);
  }
  .event-row > :nth-child(3),
  .event-row > :nth-child(4) {
    color: var(--text-secondary);
  }
  .event-row > :nth-child(4) {
    text-align: right;
  }
  .event-row > :nth-child(7) {
    grid-column: 1 / -1;
    color: var(--text);
  }
  .event-row > :nth-child(5)::before {
    content: attr(data-label) ' ';
    color: var(--text-muted);
  }
  .logs-toolbar {
    padding: 13px 15px;
  }
  .logs-filters {
    width: 100%;
  }
  .logs-search {
    flex: 1 1 160px;
  }
  .log-terminal {
    height: 60vh;
    padding: 12px 14px;
  }
  .event-row-head { display: none; }
}

@media (max-width: 520px) {
  .status-actions {
    gap: 8px;
  }
  .status-actions .btn {
    padding: 0 12px;
  }
  .status-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    width: 100%;
    overflow: visible;
  }
  .status-tabs button {
    justify-content: center;
    gap: 5px;
    min-width: 0;
    padding: 0 6px;
    font-size: 11.5px;
  }
  .status-tabs button svg {
    flex: none;
  }
  .system-banner {
    padding: 15px;
  }
  .system-banner-facts {
    gap: 8px;
  }
  .logs-toolbar {
    padding: 12px;
  }
  .small-segmented {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }
  .small-segmented button {
    justify-content: center;
    padding: 0 8px;
  }
  .logs-filters {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    width: 100%;
  }
  .level-select {
    width: 100%;
  }
  .logs-search {
    grid-column: 1 / -1;
    flex: none;
    width: 100%;
    max-width: none;
    min-width: 0;
  }
  .logs-filters .btn-compact {
    width: 100%;
    padding: 0 8px;
  }
  .chart-panel .panel-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
  }
  .chart-meta {
    text-align: left;
  }
  .rpm-chart {
    gap: 1px;
  }
  .event-row {
    padding: 10px 13px;
  }
  .status-row,
  .traffic-row {
    padding-left: 13px;
    padding-right: 13px;
  }
}
</style>
