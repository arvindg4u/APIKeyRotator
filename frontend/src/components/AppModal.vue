<template>
  <dialog
    ref="dialogEl"
    class="app-modal"
    :style="{ '--modal-width': width }"
    :aria-label="ariaLabel || title || undefined"
    @cancel.prevent="requestClose"
    @close="onNativeClose"
    @click="onBackdropClick"
  >
    <div class="app-modal-card" role="document">
      <header class="app-modal-header">
        <slot name="header">
          <div class="app-modal-title">{{ title }}</div>
        </slot>
        <button
          v-if="showClose"
          class="icon-btn app-modal-close"
          type="button"
          :aria-label="closeLabel || $t('common.closeDialog')"
          :title="closeLabel || $t('common.closeDialog')"
          @click="requestClose"
        >
          <X :size="18" />
        </button>
      </header>
      <div class="app-modal-body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="app-modal-footer">
        <slot name="footer" />
      </footer>
    </div>
  </dialog>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { X } from '@lucide/vue'
import { lockScroll, unlockScroll } from '../ui/scrollLock'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  title: { type: String, default: '' },
  ariaLabel: { type: String, default: '' },
  width: { type: String, default: '700px' },
  showClose: { type: Boolean, default: true },
  closeOnBackdrop: { type: Boolean, default: true },
  closeLabel: { type: String, default: '' },
})

const emit = defineEmits(['update:modelValue', 'opened', 'closed'])

const dialogEl = ref(null)
let scrollLocked = false
let unmounted = false

function lockPageScroll() {
  if (scrollLocked) return
  scrollLocked = true
  lockScroll()
}
function unlockPageScroll() {
  if (!scrollLocked) return
  scrollLocked = false
  unlockScroll()
}

function openDialog() {
  const el = dialogEl.value
  if (!el || el.open) return
  el.showModal()
  lockPageScroll()
  nextTick(() => emit('opened'))
}

function sync(open) {
  const el = dialogEl.value
  if (!el) return
  if (open) {
    if (!el.open) openDialog()
  } else if (el.open) {
    el.close()
  }
}

function requestClose() {
  emit('update:modelValue', false)
}

function onBackdropClick(event) {
  if (!props.closeOnBackdrop) return
  if (event.target === dialogEl.value) requestClose()
}

function onNativeClose() {
  unlockPageScroll()
  if (unmounted) return
  emit('update:modelValue', false)
  emit('closed')
}

watch(
  () => props.modelValue,
  (value) => {
    nextTick(() => sync(value))
  },
)

onMounted(() => sync(props.modelValue))

onBeforeUnmount(() => {
  unmounted = true
  const el = dialogEl.value
  if (el && el.open) el.close()
  unlockPageScroll()
})
</script>
