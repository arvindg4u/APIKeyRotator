<template>
  <div class="lang-switcher" role="group" :aria-label="t('langSwitcher.label')">
    <button
      v-for="option in availableLocales"
      :key="option.value"
      class="lang-option"
      :class="{ active: locale === option.value }"
      type="button"
      :aria-pressed="locale === option.value"
      :title="option.label"
      @click="setLocale(option.value)"
    >
      {{ option.short }}
    </button>
  </div>
</template>

<script setup>
import { availableLocales, locale, setLocale, t } from '../i18n'
</script>

<style scoped>
.lang-switcher {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg-panel);
}
.lang-option {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 26px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 650;
  line-height: 1;
  cursor: pointer;
}
.lang-option:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.lang-option.active {
  background: var(--bg-active);
  color: var(--text);
}
@media (pointer: coarse) {
  .lang-option {
    min-width: 36px;
    height: 32px;
  }
}
</style>
