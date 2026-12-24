/** the numbers of a path, for moving it */
const points = (d: string) =>
  d
    .slice(1)
    .split('L')
    .map((p) => p.split(' ').map(Number) as [number, number])
const slow = (u: number) => (u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2)
const width = (path?: Element | null) => Number(path?.getAttribute('stroke-width') ?? 0)

const WAIT = 160
/** from the first thread to leave to the last */
const SPREAD = 180
/** from the mark to the mouth, along one thread */
const RUN = 520
/** one point of a thread, from course to course */
const TRAVEL = 720
let turn = 0

/** ends the movement where it is; whoever calls this sets the paths next */
export const stay = () => void turn++

/**
 * The fork lay on mainnet's course because it was the same water. With the change in it, it leaves: from the mark to
 * the mouth, the last thread first, each from its place and its width on mainnet's course to its own. Both courses and
 * both widths are in the drawing already.
 */
export function breakAway(map: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const svg = map.querySelector('.river')
  const dry = map.querySelector('.course.dry')
  const threads = [...map.querySelectorAll<SVGPathElement>('.dry [data-on-main]')].map((path, i, all) => {
    const { uid } = path.dataset
    const paid = map.querySelector<SVGPathElement>(`.main .thread[data-uid="${uid}"]`)
    const own = points(path.dataset.own!)
    const main = points(paid?.getAttribute('d') ?? path.dataset.onMain!)
    const from = own.map((_, j) => main[Math.round((j * (main.length - 1)) / (own.length - 1))]!)
    // a wide thread has a tint under it that is as wide as the pay; its dashes are narrower, by the same part all along
    const full = width(map.querySelector(`.dry .tint[data-uid="${uid}"]`)) || width(path)
    const wide = width(path)
    return {
      path,
      own,
      from,
      wide,
      was: (wide * width(paid)) / full,
      wait: WAIT + SPREAD * (1 - i / Math.max(1, all.length - 1)),
    }
  })
  if (!svg || !dry || !threads.length) return
  svg.classList.add('leaves')
  // it lies on the river while it leaves, as it did while it was compared, and under the bank again when it has left
  const under = dry.nextSibling
  svg.querySelector('.mark')!.before(dry)
  const mine = ++turn
  const start = performance.now()
  const frame = (time: number) => {
    if (!svg.isConnected) return
    let moving = false
    for (const { path, own, from, wide, was, wait } of mine === turn ? threads : []) {
      const past = time - start - wait
      if (past < RUN + TRAVEL) moving = true
      const gone = (j: number) =>
        slow(Math.max(0, Math.min(1, (past - (RUN * j) / (own.length - 1)) / TRAVEL)))
      const between = own.map(([x, y], j) => {
        const [a, b] = from[j]!
        const k = gone(j)
        return `${(a + (x - a) * k).toFixed(1)} ${(b + (y - b) * k).toFixed(1)}`
      })
      path.setAttribute('d', `M${between.join('L')}`)
      path.setAttribute('stroke-width', (was + (wide - was) * gone((own.length - 1) / 2)).toFixed(2))
    }
    if (moving) return void requestAnimationFrame(frame)
    svg.classList.replace('leaves', 'left')
    svg.insertBefore(dry, under)
    for (const { path, wide } of threads) {
      if (mine === turn) path.setAttribute('d', path.dataset.own!)
      path.setAttribute('stroke-width', String(wide))
    }
  }
  frame(start)
}
