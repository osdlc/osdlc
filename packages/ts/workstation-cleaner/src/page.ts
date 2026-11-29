/**
 * The web view's page: `web/page.html` with the shared stylesheet and the
 * page script put inline, so the browser makes no request beyond the API.
 * The installed package reads the script the build bundled into
 * `dist/web/main.js`; a checkout running the source bundles `web/main.ts`
 * per request, so an edit is a reload, not a restart. As wayfinder's
 * `page.ts`.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { stylesheet } from './report.ts'

const path = (name: string): string => fileURLToPath(new URL(`./web/${name}`, import.meta.url))

/** Build the page; `nonce` goes on the script tag the content security policy names. */
export async function buildPage(options: { nonce?: string } = {}): Promise<string> {
  const [skeleton, script] = await Promise.all([readFile(path('page.html'), 'utf8'), buildScript()])
  const nonce = (options.nonce ?? '').replace(/[^A-Za-z0-9+/=]/g, '')
  // Each replacement is a function, so a `$` in a part is kept as it is.
  return skeleton
    .replace('<!doctype html>\n', () => '<!doctype html>\n<html lang="en">\n')
    .replace('<!-- @STYLE@ -->', () => `<style>\n${stylesheet()}</style>`)
    .replace(
      '<!-- @SCRIPT@ -->',
      () =>
        `<script type="module"${nonce === '' ? '' : ` nonce="${nonce}"`}>\n` +
        `${script.replaceAll('</script>', '<\\/script>')}</script>`,
    )
}

async function buildScript(): Promise<string> {
  const built = path('main.js')
  if (existsSync(built)) return readFile(built, 'utf8')
  try {
    // A checkout: the bundler is a dev dependency, reached only from source.
    const bundler = '../scripts/web-bundle.mjs'
    const { bundleWeb } = (await import(bundler)) as {
      bundleWeb: (entry: string) => Promise<string>
    }
    return await bundleWeb(path('main.ts'))
  } catch (err) {
    // Fail loudly in the page rather than serve a stale or empty script.
    const detail = err instanceof Error ? err.message : String(err)
    return `document.body.textContent = ${JSON.stringify(`workstation-cleaner: the page script failed to build\n\n${detail}`)};`
  }
}
