/** The sections under the tool play once, when they come into view. Without script or motion they stand finished. */
const calm = matchMedia('(prefers-reduced-motion: reduce)')

const count = (el: HTMLElement) => {
  const end = Number(el.dataset.count)
  const start = performance.now()
  const tick = (now: number) => {
    const u = Math.min(1, (now - start) / 1500)
    el.textContent = String(Math.round(end * (1 - (1 - u) ** 3)))
    if (u < 1) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/** the recorded run, line by line: the lines are all there, and get their turn */
const replay = (pre: HTMLElement) => {
  let wait = 0
  for (const line of pre.querySelectorAll('span')) {
    line.style.setProperty('--wait', `${wait}ms`)
    wait += line.classList.contains('typed') ? 700 : /unchanged$|again/.test(line.textContent!) ? 420 : 110
  }
}

if (!calm.matches && 'IntersectionObserver' in window) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue
        seen.unobserve(target)
        for (const el of target.querySelectorAll<HTMLElement>('[data-count]')) count(el)
        for (const el of target.querySelectorAll<HTMLElement>('#replay')) replay(el)
        target.classList.add('play')
      }
    },
    { threshold: 0.3 },
  )
  for (const el of document.querySelectorAll(
    '.moves, .case-table, .proof-band, .releases, .terminal, .same-epoch, .last',
  ))
    seen.observe(el)
}
