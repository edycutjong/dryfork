import type { Report } from '../report-types.ts'
import { banks, collar, nextLine, outcome, plainChange, repeat, trust } from './report.ts'
import { river } from './river.ts'
import { STYLE } from './style.ts'
import { escapeText } from './text.ts'

export const LEGEND =
  '<div class="legend"><span><i></i>mainnet stored it</span><span class="fork"><i></i>only the fork ran this</span><span>thread width: a slot\'s pay in alpha</span><span>contour lines are scenery</span></div>'

/** One self-contained file: no network, readable without script, prints cleanly. */
export function reportDocument(r: Report, { fonts = '' } = {}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
<title>Dryfork: subnet ${Number(r.netuid)}, ${escapeText(r.change.text)}</title>
<style>${fonts}${STYLE}</style></head><body>
${collar(r)}
<main>
<section class="outcome"><p class="asked">${escapeText(plainChange(r))}</p><h1>${outcome(r)}</h1><p>${escapeText(r.notForecast)}</p></section>
<div class="map">${river(r)}</div>${LEGEND}
<div class="results">${banks(r, { limit: 40 })}${trust(r)}</div>
${nextLine(r)}${repeat(r)}
</main></body></html>
`
}
