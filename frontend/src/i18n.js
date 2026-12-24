import { ref } from 'vue'
import en from './locales/en.json'
import zhCN from './locales/zh-CN.json'

const messages = {
  en,
  'zh-CN': zhCN,
}

function readStoredLocale() {
  if (typeof localStorage === 'undefined') return 'zh-CN'
  const stored = localStorage.getItem('locale')
  return stored && messages[stored] ? stored : 'zh-CN'
}

export const locale = ref(readStoredLocale())

export const availableLocales = [
  { value: 'en', label: 'English', short: 'EN' },
  { value: 'zh-CN', label: '简体中文', short: '中' },
]

function lookup(dictionary, key) {
  return String(key)
    .split('.')
    .reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), dictionary)
}

export function t(key, params = {}) {
  // Read locale.value so templates and computed properties react to changes.
  const dictionary = messages[locale.value] || messages.en
  let message = lookup(dictionary, key)
  if (typeof message !== 'string') message = lookup(messages.en, key)
  if (typeof message !== 'string') return key
  if (!params || typeof params !== 'object') return message
  return message.replace(/\{(\w+)\}/g, (match, name) => {
    const value = params[name]
    return value === undefined || value === null ? match : String(value)
  })
}

function syncDocumentLanguage() {
  if (typeof document === 'undefined') return
  document.documentElement.lang = locale.value === 'zh-CN' ? 'zh-CN' : 'en'
}

export function setLocale(value) {
  if (!messages[value]) return
  locale.value = value
  try {
    localStorage.setItem('locale', value)
  } catch {
    /* ignore storage failures */
  }
  syncDocumentLanguage()
}

export function useI18n() {
  return { t, locale, setLocale }
}

syncDocumentLanguage()

export default {
  install(app) {
    app.config.globalProperties.$t = t
  },
}
