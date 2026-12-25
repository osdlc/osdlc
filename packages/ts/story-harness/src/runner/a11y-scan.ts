/**
 * The axe-core scan of one open story, shared by `story-shots --a11y`
 * (story-a11y.e2e.ts) and `--with-a11y` (story-shots.e2e.ts).
 *
 * A story tunes the scan with the `parameters.a11y` that
 * `@storybook/addon-a11y` reads, so the panel and this check agree:
 * `test: 'off'` skips the story, `config` goes to `axe.configure`, `options`
 * to `axe.run` over the shared `A11Y_OPTIONS` (./a11y.ts), and `context` replaces
 * the whole document as what is scanned.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test, type Page } from '@playwright/test'
import { A11Y_OPTIONS } from './a11y.ts'
import { storyParameters, type Theme } from './story.ts'

interface A11yParameters {
  test?: 'off' | 'todo' | 'error'
  config?: Record<string, unknown>
  options?: Record<string, unknown>
  context?: unknown
}

interface Violation {
  id: string
  impact: string | null
  help: string
  helpUrl: string
  nodes: Array<{ target: unknown[]; failureSummary?: string }>
}

// Read on the first scan: the container installs axe-core only for a run that scans.
let axeSource: string | undefined
const readAxe = () =>
  (axeSource ??= readFileSync(
    createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
    'utf8',
  ))

/**
 * Runs axe-core over the story the page has open. Violations are written to
 * `<A11Y_DIR, else ARTIFACTS_DIR>/a11y/<id>--<theme>.json`. Returns a line for
 * each violation that fails the story: none for a `test: 'todo'` story, whose
 * violations become an annotation. Returns null, unscanned, when
 * `parameters.a11y.test` is `off`.
 */
export async function scanStory(page: Page, id: string, theme: Theme): Promise<string[] | null> {
  const params = await storyParameters<A11yParameters>(page, 'a11y')
  if (params.test === 'off') return null

  await page.addScriptTag({ content: readAxe() })
  const violations = await page.evaluate(
    async ({ params, base }) => {
      const axe = (window as any).axe
      if (params.config) axe.configure(params.config)
      const options = {
        ...base,
        ...params.options,
        rules: { ...base.rules, ...(params.options?.rules as object | undefined) },
      }
      const result = await axe.run(params.context ?? document, options)
      return result.violations as Violation[]
    },
    { params, base: A11Y_OPTIONS },
  )

  if (violations.length > 0) {
    const dir = join(process.env.A11Y_DIR || process.env.ARTIFACTS_DIR || './test-results', 'a11y')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `${id}--${theme}.json`),
      JSON.stringify({ id, theme, violations }, null, 2),
    )
  }
  const summary = violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  )
  if (params.test !== 'todo') return summary
  test.info().annotations.push({ type: 'a11y-todo', description: summary.join('\n') })
  return []
}
