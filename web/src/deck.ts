/** One stage of 1920 x 1080, scaled to the window. Without script the slides stand one under the other. */
const stage = document.getElementById('stage')!
const slides = [...document.querySelectorAll<HTMLElement>('.slide')]
const notes = document.getElementById('notes')!
const said = [...notes.children] as HTMLElement[]
const root = document.documentElement
let at = 0
/** a phone held upright: every slide as wide as the screen, one under the other */
const upright = matchMedia('(max-width: 699px) and (orientation: portrait)')

function fit() {
  // clientWidth, not innerWidth: on a phone the unscaled slides widen innerWidth before it is read
  root.style.setProperty('--z', String(upright.matches ? root.clientWidth / 1920 : 0.25))
  const under = document.querySelector<HTMLElement>('.controls')!.offsetHeight
  const beside = root.classList.contains('presenting') ? notes.offsetHeight : 0
  const [w, h] = [innerWidth, innerHeight - under - beside]
  root.style.setProperty('--k', String(Math.min(w / 1920, h / 1080)))
}
function go(to: number, push = true) {
  at = Math.max(0, Math.min(slides.length - 1, to))
  slides.forEach((s, i) => {
    s.classList.toggle('now', i === at)
    s.toggleAttribute('inert', i !== at && !root.classList.contains('all'))
  })
  said.forEach((p, i) => {
    p.toggleAttribute('hidden', i !== at)
  })
  document.getElementById('at')!.textContent = `${at + 1} / ${slides.length}`
  if (push) history.replaceState(null, '', `#${at + 1}`)
  if (push && root.classList.contains('all')) slides[at]!.scrollIntoView({ block: 'start' })
}
function overview(on: boolean) {
  root.classList.toggle('all', on)
  go(at)
  if (on) slides[at]!.scrollIntoView({ block: 'center' })
}
function present() {
  notes.hidden = !root.classList.toggle('presenting')
  fit()
}

root.classList.add('deck')
addEventListener('resize', fit)
addEventListener('hashchange', () => go(Number(location.hash.slice(1)) - 1, false))
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const onControl = (e.target as Element).closest?.('a, button')
  if ((e.key === ' ' || e.key === 'Enter') && onControl) return
  const step = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[
    e.key
  ]
  if (step) {
    e.preventDefault()
    go(at + step)
  } else if (e.key === 'Home') go(0)
  else if (e.key === 'End') go(slides.length - 1)
  else if (e.key === 'Escape') overview(!root.classList.contains('all'))
  else if (e.key === 'Enter' && root.classList.contains('all')) overview(false)
  else if (e.key === 'p' || e.key === 'P') present()
  else if (e.key === 'c' || e.key === 'C') root.classList.toggle('outlined')
})
document.getElementById('back')!.addEventListener('click', () => go(at - 1))
document.getElementById('on')!.addEventListener('click', () => go(at + 1))
stage.addEventListener('click', (e) => {
  const picked = slides.findIndex((s) => s.contains(e.target as Node))
  if (!root.classList.contains('all') || upright.matches || picked < 0) return
  at = picked
  overview(false)
})
let from = 0
stage.addEventListener('pointerdown', (e) => (from = e.clientX))
stage.addEventListener('pointerup', (e) => {
  if (Math.abs(e.clientX - from) > 50 && !root.classList.contains('all')) go(at + (e.clientX < from ? 1 : -1))
})
upright.addEventListener('change', () => {
  fit()
  overview(upright.matches)
})
fit()
root.classList.toggle('all', upright.matches)
go((Number(location.hash.slice(1)) || 1) - 1, false)
