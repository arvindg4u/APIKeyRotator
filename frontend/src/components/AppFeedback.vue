<template>
  <Teleport to="body">
    <div class="toast-region" role="status" aria-live="polite" aria-atomic="false">
      <TransitionGroup name="toast">
        <div v-for="item in feedbackState.toasts" :key="item.id" class="toast-item" :class="'toast-' + item.type">
          <component :is="toastIcon(item.type)" :size="16" />
          <span class="toast-message">{{ item.message }}</span>
          <button class="toast-close" type="button" :aria-label="$t('common.dismissNotification')" @click="dismissToast(item.id)">
            <X :size="14" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>

  <AppModal
    :model-value="dialog.open"
    width="440px"
    :title="dialog.title"
    @update:model-value="onDialogToggle"
    @opened="focusPromptInput"
  >
    <div class="feedback-dialog-body">
      <div class="feedback-dialog-icon" :class="{ danger: dialog.danger }">
        <TriangleAlert v-if="dialog.danger || dialog.mode === 'prompt'" :size="18" />
        <CircleHelp v-else :size="18" />
      </div>
      <p class="feedback-dialog-message">{{ dialog.message }}</p>
      <template v-if="dialog.mode === 'prompt'">
        <label class="sr-only" for="feedback-prompt-input">{{ dialog.title }}</label>
        <input
          id="feedback-prompt-input"
          ref="promptInput"
          v-model="dialog.inputValue"
          class="text-input"
          type="text"
          autocomplete="off"
          :placeholder="dialog.placeholder"
          :aria-invalid="dialog.error ? 'true' : undefined"
          @input="dialog.error = ''"
          @keydown.enter.prevent="closeFeedbackDialog(true)"
        />
        <p v-if="dialog.error" class="field-error" role="alert">{{ dialog.error }}</p>
      </template>
    </div>
    <template #footer>
      <button class="btn btn-ghost" type="button" @click="closeFeedbackDialog(false)">{{ dialog.cancelText }}</button>
      <button
        class="btn"
        :class="dialog.danger ? 'btn-danger' : 'btn-primary'"
        type="button"
        @click="closeFeedbackDialog(true)"
      >
        {{ dialog.confirmText }}
      </button>
    </template>
  </AppModal>
</template>

<script setup>
import { nextTick, ref } from 'vue'
import { CheckCircle2, CircleHelp, Info, TriangleAlert, X, XCircle } from '@lucide/vue'
import AppModal from './AppModal.vue'
import { closeFeedbackDialog, dismissToast, feedbackState } from '../ui/feedback'

const dialog = feedbackState.dialog
const promptInput = ref(null)

function toastIcon(type) {
  if (type === 'success') return CheckCircle2
  if (type === 'error') return XCircle
  if (type === 'warning') return TriangleAlert
  return Info
}

function onDialogToggle(open) {
  if (!open) closeFeedbackDialog(false)
}

function focusPromptInput() {
  if (dialog.mode !== 'prompt') return
  nextTick(() => {
    const el = promptInput.value
    if (el) {
      el.focus()
      el.select()
    }
  })
}
</script>
