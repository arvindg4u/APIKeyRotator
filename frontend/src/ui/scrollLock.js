let openCount = 0

export function lockScroll() {
  openCount += 1
  document.documentElement.classList.add('modal-open')
}

export function unlockScroll() {
  openCount = Math.max(0, openCount - 1)
  if (openCount === 0) document.documentElement.classList.remove('modal-open')
}
