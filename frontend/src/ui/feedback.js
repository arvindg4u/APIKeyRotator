import { reactive } from 'vue'
import { t } from '../i18n'

let nextToastId = 1

export const feedbackState = reactive({
  toasts: [],
  dialog: {
    open: false,
    mode: 'confirm',
    title: '',
    message: '',
    confirmText: t('common.confirm'),
    cancelText: t('common.cancel'),
    danger: false,
    inputValue: '',
    placeholder: '',
    error: '',
    validator: null,
    resolve: null,
  },
})

function normalize(input, duration) {
  if (input && typeof input === 'object') {
    return {
      message: String(input.message ?? ''),
      duration: typeof input.duration === 'number' ? input.duration : duration,
    }
  }
  return { message: String(input ?? ''), duration }
}

export function dismissToast(id) {
  const index = feedbackState.toasts.findIndex((item) => item.id === id)
  if (index !== -1) feedbackState.toasts.splice(index, 1)
}

function pushToast(type, input, duration = 2600) {
  const payload = normalize(input, duration)
  if (!payload.message) return 0
  const id = nextToastId++
  feedbackState.toasts.push({ id, type, message: payload.message })
  if (payload.duration > 0) {
    window.setTimeout(() => {
      const index = feedbackState.toasts.findIndex((item) => item.id === id)
      if (index !== -1) feedbackState.toasts.splice(index, 1)
    }, payload.duration)
  }
  // Keep the toast stack bounded on low-memory devices.
  if (feedbackState.toasts.length > 4) feedbackState.toasts.splice(0, feedbackState.toasts.length - 4)
  return id
}

export const toast = {
  success: (input, duration) => pushToast('success', input, duration),
  error: (input, duration) => pushToast('error', input, duration),
  warning: (input, duration) => pushToast('warning', input, duration),
  info: (input, duration) => pushToast('info', input, duration),
}

/** Show a fallback error toast only when the API wrapper has not already shown one. */
export function toastApiError(error, fallback) {
  if (!error?.notified) toast.error(fallback)
}

function openDialog(mode, options = {}) {
  return new Promise((resolve) => {
    const dialog = feedbackState.dialog
    if (dialog.resolve) {
      const previous = dialog.resolve
      dialog.resolve = null
      previous(mode === 'prompt' ? null : false)
    }
    Object.assign(dialog, {
      open: true,
      mode,
      title: options.title || '',
      message: options.message || '',
      confirmText: options.confirmText || t('common.confirm'),
      cancelText: options.cancelText || t('common.cancel'),
      danger: !!options.danger,
      inputValue: options.initialValue || '',
      placeholder: options.placeholder || '',
      error: '',
      validator: typeof options.validator === 'function' ? options.validator : null,
      resolve,
    })
  })
}

export function confirmDialog(options = {}) {
  return openDialog('confirm', options)
}

export function promptDialog(options = {}) {
  return openDialog('prompt', options)
}

export function closeFeedbackDialog(confirmed) {
  const dialog = feedbackState.dialog
  if (!dialog.open) return

  if (confirmed && dialog.mode === 'prompt') {
    const validation = dialog.validator ? dialog.validator(dialog.inputValue) : true
    if (validation !== true) {
      dialog.error = typeof validation === 'string' ? validation : t('common.fieldRequired')
      return
    }
  }

  const resolve = dialog.resolve
  const result = confirmed ? (dialog.mode === 'prompt' ? dialog.inputValue : true) : dialog.mode === 'prompt' ? null : false
  dialog.open = false
  dialog.resolve = null
  dialog.error = ''
  if (resolve) resolve(result)
}
