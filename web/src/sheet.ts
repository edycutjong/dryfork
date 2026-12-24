import { type Report, type RiverOptions, river, type Shape } from '@dryfork/core/view'

/** the first screen on a wide window: the river bends round the words, which stand on cleared land */
export const SHEET: Shape = {
  w: 1440,
  h: 700,
  water: 92,
  trunk: [
    [884, -150],
    [846, -50],
    [812, 36],
    [778, 128],
    [806, 214],
    [886, 270],
  ],
  main: [
    [886, 270],
    [972, 304],
    [1064, 282],
    [1134, 222],
    [1186, 178],
    [1232, 172],
  ],
  dry: [
    [886, 270],
    [872, 350],
    [896, 438],
    [972, 500],
    [1076, 526],
    [1156, 522],
    [1222, 520],
  ],
  spread: 196,
  labels: 8,
  forkLabels: 6,
  grid: 11,
  names: { main: [908, 138], dry: [668, 588], same: [940, 420], size: 46 },
}

/** its bank is measured from the river, so the land reaches as far left as the window does */
const LAND =
  '<path class="land" d="M-3000 -400H688C742 -200 704 40 676 150 646 262 742 330 742 424 742 530 610 500 566 590 536 652 560 700 540 1100H-3000Z"/>'

/** the ground goes on below the sheet: the question's form can need more room than the river */
const GROUND: Shape = { ...SHEET, h: 1040, bleed: 88, labels: 0, names: null }
const CONTOURS = /<g class="contours"[\s\S]*?<\/g>/
const ground = new Map<number, string>()

export const sheet = (r: Report, options: RiverOptions = {}) => {
  const land = r.netuid % 7 // what the contour lines are drawn from
  if (!ground.has(land)) ground.set(land, CONTOURS.exec(river(r, { shape: GROUND }))![0])
  return river(r, { ...options, shape: SHEET })
    .replace('<svg ', '<svg preserveAspectRatio="xMaxYMid meet" ')
    .replace(CONTOURS, () => ground.get(land)! + LAND)
}
