/**
 * DOM setup for the Vue wrapper tests, and the only place they get Vue (or
 * anything that touches the DOM at init) from.
 *
 * `@vue/runtime-dom` captures `document` at module-init time, so happy-dom
 * has to be registered before Vue is ever evaluated. Static imports evaluate
 * before this module's body runs, so the ordering is enforced with dynamic
 * imports here.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

/** Vue, guaranteed to have initialized against a DOM. */
export const vue = await import('vue')

/** The package's Vue entry, likewise. */
export const editorVue = await import('../src/vue/index.ts')

/** The core entry, likewise. */
export const editorCore = await import('../src/index.ts')

/** Test helpers, loaded after DOM registration for consistency. */
export const helpers = await import('./helpers.ts')

/** The decoration builders, which the package keeps internal. */
export const editorDecorations = await import('../src/decorations.ts')

/** The findings module, whose line probe the package keeps internal. */
export const editorFindings = await import('../src/findings.ts')
