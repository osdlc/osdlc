/**
 * The overlay titlebar's drag region is ONE fact spread over three files, and
 * every way it breaks is silent — the window simply cannot be moved.
 *
 * 1. The markup. `titleBarStyle: 'Overlay'` removes the OS titlebar, so the
 *    web content must offer `data-tauri-drag-region` boxes instead.
 * 2. The capability. Tauri refuses `start_dragging` unless the window is
 *    granted `core:window:allow-start-dragging`, which `core:window:default`
 *    does NOT include. The markup above then does nothing at all.
 * 3. The cover. Tauri walks up from the mousedown target and a bare attribute
 *    drags only on a DIRECT hit, so a child stretched over one of those boxes
 *    swallows its drag region. `ShellExperienceStrip` is exactly that child
 *    for the spacer, which is how the empty titlebar run went dead once.
 *
 * The markup halves are pinned at the source-text level, as in
 * `componentSetupBindings.test.ts`; the `/lab` overlay specimen asserts the
 * rendered attributes in `shell-titlebar.e2e.ts`.
 */
import { dirname as pathDirname } from 'node:path'
import { fileURLToPath as urlToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const HERE = pathDirname(urlToPath(import.meta.url))
const DRAG_ATTR = 'data-tauri-drag-region'
const START_DRAGGING = 'core:window:allow-start-dragging'

function component(name: string): string {
  return readFileSync(join(HERE, '../app/components', name), 'utf8')
}

/** The opening tag of the element carrying `marker`, comments stripped. */
function openingTag(source: string, marker: string): string {
  const body = source.replace(/<!--[\s\S]*?-->/g, ' ')
  const at = body.indexOf(marker)
  expect(at, `${marker} is in the template`).toBeGreaterThan(-1)
  const start = body.lastIndexOf('<', at)
  return body.slice(start, body.indexOf('>', at) + 1)
}

describe('the overlay titlebar drag region', () => {
  test('the capability grants start-dragging, which core:window:default omits', () => {
    const capability = JSON.parse(
      readFileSync(join(HERE, '../capabilities/shell-windows.json'), 'utf8'),
    ) as { windows: string[]; permissions: string[] }

    expect(capability.permissions).toContain(START_DRAGGING)
    // The workbench window is the one that declares the overlay style.
    expect(capability.windows).toContain('main')
  })

  test('ShellTitlebar drags from the header, the overlay inset and the spacer', () => {
    const source = component('ShellTitlebar.vue')

    expect(openingTag(source, 'data-shell-titlebar-overlay')).toContain(DRAG_ATTR)
    expect(openingTag(source, 'shell-titlebar__overlay-inset')).toContain(DRAG_ATTR)
    expect(openingTag(source, 'shell-titlebar__spacer')).toContain(DRAG_ATTR)
  })

  test('the experience strip carries its own, since it covers the spacer', () => {
    const tag = openingTag(component('ShellExperienceStrip.vue'), 'data-shell-experience-strip')

    expect(tag).toContain(`:${DRAG_ATTR}="props.overlay`)
    // Bare, not `deep` — Cargo.toml floors Tauri at 2 and `deep` arrived in
    // 2.11, where an older script would match the value to nothing.
    expect(tag).toContain(`"props.overlay ? '' : undefined"`)
  })

  test('the layout hands the strip the same overlay flag it hands the titlebar', () => {
    const layout = readFileSync(join(HERE, '../app/layouts/default.vue'), 'utf8')

    // Not the whole opening tag: `ShellTitlebar` also takes the chrome gates'
    // `merged` and `material`, which are a different axis. The
    // claim here is only that the overlay flag reaches both components.
    expect(layout).toContain('<ShellTitlebar\n        :overlay="overlayTitlebar"')
    expect(layout).toContain('<ShellExperienceStrip :overlay="overlayTitlebar" />')
  })
})
