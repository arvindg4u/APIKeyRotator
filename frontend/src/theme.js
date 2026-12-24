import { ref } from 'vue'

const initial =
  typeof document !== 'undefined' && !document.documentElement.classList.contains('dark') ? 'light' : 'dark'
const theme = ref(initial)

let firstFrame = 0
let secondFrame = 0

function applyTheme(value, persist = true) {
  if (typeof document === 'undefined') return
  const html = document.documentElement
  const shouldBeDark = value === 'dark'
  const changed = html.classList.contains('dark') !== shouldBeDark

  if (changed) {
    // Suppress every transition while the palette swaps so the toggle paints
    // in a single frame instead of cross-fading the whole page.
    if (firstFrame) cancelAnimationFrame(firstFrame)
    if (secondFrame) cancelAnimationFrame(secondFrame)
    html.classList.add('theme-switching')
    html.classList.toggle('dark', shouldBeDark)
    html.style.colorScheme = shouldBeDark ? 'dark' : 'light'
    firstFrame = requestAnimationFrame(() => {
      firstFrame = 0
      secondFrame = requestAnimationFrame(() => {
        secondFrame = 0
        html.classList.remove('theme-switching')
      })
    })
  }

  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', shouldBeDark ? '#050507' : '#f5f5f7')
  if (persist) {
    try {
      localStorage.setItem('theme', value)
    } catch {
      /* ignore storage failures */
    }
  }
}

export function initTheme() {
  applyTheme(theme.value, false)
}

export function useTheme() {
  const toggleTheme = () => {
    theme.value = theme.value === 'dark' ? 'light' : 'dark'
    applyTheme(theme.value)
  }
  return { theme, toggleTheme }
}
