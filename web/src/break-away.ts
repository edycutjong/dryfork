/** the numbers of a path, for moving it */
const points = (d: string) =>
  d
    .slice(1)
    .split('L')
    .map((p) => p.split(' ').map(Number) as [number, number])
const slow = (u: number) => (u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2)

const WAIT = 180
const SPREAD = 220
const TRAVEL = 950
let turn = 0

/** ends the movement where it is; whoever calls this sets the paths next */
export const stay = () => void turn++

/**
 * The fork lay on mainnet's course because it was the same water. With the change in it, it leaves: the last thread
 * first, each from its place on mainnet's course to its own. Both courses are in the drawing already.
 */
export function breakAway(map: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const svg = map.querySelector('.river')
  const threads = [...map.querySelectorAll<SVGPathElement>('.dry [data-on-main]')].map((path, i, all) => {
    const own = points(path.dataset.own!)
    const main = points(path.dataset.onMain!)
    const from = own.map((_, j) => main[Math.round((j * (main.length - 1)) / (own.length - 1))]!)
    return { path, own, from, wait: WAIT + SPREAD * (1 - i / Math.max(1, all.length - 1)) }
  })
  if (!svg || !threads.length) return
  svg.classList.add('leaves')
  const mine = ++turn
  const start = performance.now()
  const frame = (time: number) => {
    if (mine !== turn || !svg.isConnected) return
    let moving = false
    for (const { path, own, from, wait } of threads) {
      const u = Math.max(0, Math.min(1, (time - start - wait) / TRAVEL))
      const k = slow(u)
      if (u < 1) moving = true
      const between = own.map(([x, y], j) => {
        const [a, b] = from[j]!
        return `${(a + (x - a) * k).toFixed(1)} ${(b + (y - b) * k).toFixed(1)}`
      })
      path.setAttribute('d', u === 1 ? path.dataset.own! : `M${between.join('L')}`)
    }
    if (moving) requestAnimationFrame(frame)
  }
  frame(start)
}
