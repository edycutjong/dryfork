import { readFile, writeFile } from 'node:fs/promises'
import type { Report } from '@dryfork/core'
import { reportDocument } from '@dryfork/core'

const FACES = [
  ['Alegreya', 800, 'normal', 'alegreya-latin-800-normal'],
  ['Alegreya', 900, 'italic', 'alegreya-latin-900-italic'],
  ['Alegreya Sans', 400, 'normal', 'alegreya-sans-latin-400-normal'],
  ['Alegreya Sans', 700, 'normal', 'alegreya-sans-latin-700-normal'],
  ['Azeret Mono', 400, 'normal', 'azeret-mono-latin-400-normal'],
] as const

/** the faces inside the file, so that it looks the same with no network */
export async function fontFaces(folder: URL): Promise<string> {
  const faces = await Promise.all(
    FACES.map(async ([family, weight, style, file]) => {
      const data = (await readFile(new URL(`${file}.woff2`, folder))).toString('base64')
      return `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url(data:font/woff2;base64,${data}) format("woff2")}`
    }),
  )
  return faces.join('')
}

export async function writeHtml(file: string, report: Report, folder: URL): Promise<void> {
  await writeFile(file, reportDocument(report, { fonts: await fontFaces(folder) }))
}
