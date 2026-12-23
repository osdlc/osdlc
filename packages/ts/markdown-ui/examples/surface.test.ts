// Mount `MdSurface` and `MdViewer`. Nuxt supplies the auto-imports the layer reads at runtime, so
// this file installs the same four by hand. Everything else is imported by the path a consumer uses.
import { afterEach, expect, test } from 'vitest'
import { createApp, h, ref, type App } from 'vue'
import { isImeKeydown } from '@osdlc/ui/app/utils/keys'

import type { MarkdownProvider } from '@osdlc/markdown-ui/app/utils/mdTypes'

const provider: MarkdownProvider = {
  searchNotes: () => Promise.resolve([]),
  searchTags: () => Promise.resolve([]),
  resolveLink: (target) => ({ kind: 'missing', display: target }),
  assetUrl: (target) => target,
}

const globals = globalThis as Record<string, unknown>
const KEYS = ['isImeKeydown', 'useDsOs', 'matchChord', 'useDsTheme']
const saved = Object.fromEntries(KEYS.map((key) => [key, globals[key]]))
let mounted: { app: App; host: HTMLElement } | null = null

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  Object.assign(globals, saved)
})

function installAutoImports(): void {
  globals.isImeKeydown = isImeKeydown
  globals.useDsOs = () => ({ os: ref('mac') })
  globals.matchChord = () => false
  globals.useDsTheme = () => ({ isDark: ref(false) })
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('MdSurface in live mode mounts an editor over the note body', async () => {
  installAutoImports()
  const MdSurface = (await import('@osdlc/markdown-ui/app/components/MdSurface.vue')).default
  const host = document.createElement('div')
  document.body.appendChild(host)
  let ready = false
  const app = createApp({
    render: () =>
      h(MdSurface, {
        modelValue: '# Note\n\nSome prose.\n',
        mode: 'live',
        provider,
        onReady: () => {
          ready = true
        },
      }),
  })
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }
  await until(() => ready)
  expect(host.querySelector('.cm-content')).not.toBeNull()
}, 20_000)

test('MdSurface in source mode shows the markdown as written', async () => {
  installAutoImports()
  const MdSurface = (await import('@osdlc/markdown-ui/app/components/MdSurface.vue')).default
  const host = document.createElement('div')
  document.body.appendChild(host)
  let ready = false
  const app = createApp({
    render: () =>
      h(MdSurface, {
        modelValue: '**bold**\n',
        mode: 'source',
        provider,
        onReady: () => {
          ready = true
        },
      }),
  })
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }
  await until(() => ready)
  expect(host.querySelector('.cm-content')?.textContent).toContain('**bold**')
}, 20_000)

test('MdSurface in read mode renders the note and loads no editor', async () => {
  installAutoImports()
  const MdSurface = (await import('@osdlc/markdown-ui/app/components/MdSurface.vue')).default
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(MdSurface, { modelValue: '# Heading\n', mode: 'read', provider }),
  })
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }
  await until(() => host.querySelector('h1') !== null)
  expect(host.querySelector('h1')?.textContent).toContain('Heading')
  expect(host.querySelector('.cm-content')).toBeNull()
}, 20_000)

test('MdViewer renders a note body alone', async () => {
  installAutoImports()
  const MdViewer = (await import('@osdlc/markdown-ui/app/components/MdViewer.vue')).default
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(MdViewer, { body: '## Reading view\n' }),
  })
  app.config.warnHandler = () => {}
  app.mount(host)
  mounted = { app, host }
  await until(() => host.querySelector('h2') !== null)
  expect(host.querySelector('h2')?.textContent).toContain('Reading view')
}, 20_000)
