/**
 * useDsOs — OS adaptation for @osdlc/ui apps
 * (docs/guide/design-system.md §3).
 *
 * Detects the host platform from `navigator` and stamps
 * `html[data-os="mac" | "windows" | "linux"]`. app/assets/css/os.css keys
 * its token overrides on `windows` only: mac values are the `:root`
 * defaults, so `linux` (and an absent attribute) render with the mac skin.
 * Linux is its own value rather than `mac` because the chord convention is
 * not the skin: `mod` is Control everywhere but mac. An explicit override
 * via `setOs()` beats detection — useful for previews and settings.
 *
 * The skin stamping is installed once per app, by whichever call comes
 * first, so the composable stays a plain accessor no matter how often it
 * is called. Components never read `data-os` themselves — OS switching
 * changes tokens ONLY. They MAY read `os` to resolve platform
 * conventions, e.g. which key `mod` means in a chord (chords.ts
 * `matchChord`).
 *
 * @experimental
 */

import { computed, effectScope, toRaw, watch } from 'vue'
import { useState } from '#imports'

import type { DsOs } from '../utils/os'

/**
 * Best-effort platform sniff. Linux, ChromeOS and Android are `linux`: the
 * mac skin, but Control for `mod`. A `navigator` that names no desktop
 * platform at all — Node and Bun give their runtime name, as does an SSR
 * pass — keeps the mac default.
 */
function detectOs(): DsOs {
  if (typeof navigator === 'undefined') return 'mac'
  const probe = `${navigator.userAgent} ${navigator.platform ?? ''}`
  if (/windows|win32|win64/i.test(probe)) return 'windows'
  if (/mac|iphone|ipad/i.test(probe)) return 'mac'
  if (/linux|x11|cros|android/i.test(probe)) return 'linux'
  return 'mac'
}

function applyOsAttribute(value: DsOs) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-os', value)
}

export function useDsOs() {
  // Shared across calls so an override set anywhere wins everywhere.
  const override = useState<DsOs | null>('ds-os-override', () => null)
  const detected = useState<DsOs>('ds-os-detected', () => detectOs())
  // Guards the one `data-os` watcher.
  //
  // In `useState`, not a module-level flag (useAppearance's `effectsInstalled`),
  // so the guard is scoped the same way the state it guards is: a second app
  // instance in the same JS realm (an HMR full reload, a test harness) gets
  // fresh refs AND installs its own stamping, rather than inheriting a flag
  // that says one is already watching refs it cannot see.
  //
  // A box unwrapped with `toRaw`, not a bare boolean, because the guard is read
  // and then written below. Vue lets a component's render effect recurse, so
  // writing through the reactive proxy would invalidate the dependency the read
  // just registered — an extra render pass for any host whose first `useDsOs()`
  // call lands in a render function. Writing to the raw target bypasses the
  // proxy's setter, so it triggers no one. `toRaw` rather than `markRaw`:
  // `markRaw`'s flag is a non-enumerable property, so it does not survive
  // payload serialization and would stop holding the moment a consumer turned
  // SSR on.
  const stamped = toRaw(useState('ds-os-stamped', () => ({ installed: false })).value)

  /** Effective OS skin: explicit override, else detected platform. */
  const os = computed<DsOs>(() => override.value ?? detected.value)

  /** Force a platform ('mac' | 'windows' | 'linux'), or `null` to return to detection. */
  function setOs(value: DsOs | null) {
    override.value = value
  }

  // `typeof document`, not Nuxt's `import.meta.client` (useAppearance's guard):
  // that flag is a build-time replacement the Nuxt bundler performs, and it
  // reads `undefined` under any rig that does not define it. All the guard has
  // to do is keep the watcher out of a non-browser evaluation, which
  // `typeof document` does under every rig.
  //
  // Detection is re-run here, in the browser. Under SSR the `useState`
  // initializer above runs on the server, sniffs Node's `navigator`, and that
  // value reaches the client in the payload, where the initializer never runs
  // again. The server pass never gets here (no document), so the first call in
  // the browser replaces it with the browser's own answer. That first call
  // lands before or during hydration, so on a browser whose OS differs from
  // the server's guess, anything a server-rendered template drew from `os`
  // mismatches the markup. Vue warns (dev) and patches a mismatched TEXT node
  // to the browser's value, but a mismatched attribute or class keeps the
  // server's value until that binding next changes. So a template that binds
  // `os` to an attribute or class in server-rendered markup should resolve it
  // after mount. `data-os` itself is safe: the watcher below stamps it, not a
  // template. The server's guess is never right for every browser, so the
  // browser wins.
  //
  // Installed once per app, in a detached scope. `useDsOs()` is called as a
  // plain accessor — a keybinding dispatcher reads `os` inside a global
  // keydown handler — and a `watch()` created outside a component's setup has
  // no owning scope to release it, so a per-call watcher would accumulate one
  // live effect per keystroke. Detached so the stamping outlives whichever component
  // happened to call first, rather than stopping when that one unmounts; it
  // then lives as long as the app whose guard admitted it.
  if (typeof document !== 'undefined' && !stamped.installed) {
    stamped.installed = true
    detected.value = detectOs()
    effectScope(true).run(() => {
      watch(os, applyOsAttribute, { immediate: true })
    })
  }

  return {
    os,
    detected,
    setOs,
  }
}
