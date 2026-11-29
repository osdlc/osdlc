/**
 * `report`: a saved plan or receipt as one HTML file, its styles inline and
 * no script, so it opens anywhere and can be passed on. The markup is
 * `web/render.ts`'s, the same the web view shows.
 */

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

import { cssSheet } from '@osdlc/ux'

import { parsePlan, readPlan, ReceiptSchema, type Plan, type Receipt } from './plan.ts'
import { planView, receiptView, type Tilde } from './view.ts'
import {
  escapeHtml,
  rawJson,
  renderPlan,
  renderReceipt,
  rowData,
  type RawOptions,
} from './web/render.ts'
import { VERSION } from './version.generated.ts'

/** The custom-property prefix of the tokens: `--wc-bg-base`. */
export const TOKEN_PREFIX = 'wc'

/** The shared stylesheet: `web/styles.css`, next to this module in `src/` and in `dist/`. */
export function stylesheet(): string {
  return (
    cssSheet({ prefix: TOKEN_PREFIX }) +
    readFileSync(fileURLToPath(new URL('./web/styles.css', import.meta.url)), 'utf8')
  )
}

/**
 * What a report file holds. `json` is the file as read, before the schema:
 * the report's raw folds show it, so a field this version does not know
 * still shows.
 */
export type Saved =
  | { kind: 'plan'; plan: Plan; json?: unknown }
  | { kind: 'receipt'; receipt: Receipt; json?: unknown }

/** A plan or a receipt, from its JSON text: a receipt has `steps`. `source` names it in errors. */
export function parseSaved(text: string, source: string): Saved {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`${source}: not JSON`)
  }
  if (typeof json === 'object' && json !== null && 'steps' in json) {
    const parsed = ReceiptSchema.safeParse(json)
    if (!parsed.success)
      throw new Error(`${source}: not a workstation-cleaner receipt: ${parsed.error.message}`)
    return { kind: 'receipt', receipt: parsed.data, json }
  }
  return { kind: 'plan', plan: parsePlan(text, source), json }
}

/**
 * The plan a receipt ran, to show its sizes and reasons: `given`, else the
 * file the receipt names when it is still there and reads as a plan. A
 * receipt of a swept run names `(swept)`, so it has none.
 */
export function planFor(receipt: Receipt, given?: string): Plan | undefined {
  if (given !== undefined) return readPlan(given)
  if (!isAbsolute(receipt.plan) || !existsSync(receipt.plan)) return undefined
  try {
    return readPlan(receipt.plan)
  } catch {
    return undefined
  }
}

/** One page: the title, a read-only line, then `body`. */
export function htmlDocument(title: string, body: string): string {
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `<title>${escapeHtml(title)}</title>\n<style>\n${stylesheet()}</style>\n</head>\n<body>\n<div class="wrap">\n` +
    `<header class="top"><h1>${escapeHtml(title)}</h1><span class="readonly">report only: this file deletes nothing</span>` +
    `<span class="muted">workstation-cleaner ${escapeHtml(VERSION)}</span></header>\n` +
    body +
    '\n</div>\n</body>\n</html>\n'
  )
}

/** The raw folds of `saved`: each row's JSON, and the whole file's at the end. */
function rawOf(saved: Saved): RawOptions {
  const doc = saved.json ?? (saved.kind === 'plan' ? saved.plan : saved.receipt)
  return {
    row: (id) => {
      const row = rowData(doc, id)
      return row === undefined ? undefined : rawJson(row)
    },
    doc: rawJson(doc),
  }
}

/**
 * `saved` as a whole HTML file. `plan` is a receipt's plan, for sizes. With
 * `raw` each row has a fold with its JSON and the file's JSON comes last, so
 * the file is about three times the size of the JSON; without it, neither.
 */
export function reportHtml(
  saved: Saved,
  opts: { plan?: Plan | undefined; tilde?: Tilde; raw?: boolean } = {},
): string {
  const tilde = opts.tilde === undefined ? {} : { tilde: opts.tilde }
  const raw = opts.raw === true ? rawOf(saved) : undefined
  if (saved.kind === 'plan') {
    return htmlDocument('workstation-cleaner plan', renderPlan(planView(saved.plan, tilde), raw))
  }
  return htmlDocument(
    'workstation-cleaner receipt',
    renderReceipt(receiptView(saved.receipt, opts.plan, tilde), raw),
  )
}
