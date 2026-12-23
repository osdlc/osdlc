/**
 * Two `<script setup>` call sites where a composable must be bound at the
 * right time, pinned at the source-text level the way `tokensCascade.test.ts`
 * pins `tokens.css`. The composables' own contracts are asserted behaviourally
 * elsewhere (`useSettingsSection.test.ts`); this file asserts the components
 * hold up their end.
 *
 * 1. `SettingsZodSection` is ONE instance reused by every declarative row of
 *    the settings nav — clicking General -> Notes patches its props, it does
 *    not remount. Handing `useSettingsSection` the prop's VALUE binds the save
 *    target to whichever section happened to be open first, so the Notes form
 *    is persisted into the `shell` namespace.
 * 2. `ShellPalette` calls `useDsOs()` once in setup and reads `os` inside its
 *    computed getters, rather than calling `useDsOs()` on every recompute.
 *    `useDsOs` installs its `data-os` watcher once per app itself (see
 *    `packages/ts/ui/app/composables/useDsOs.ts`).
 */
import { dirname as pathDirname } from 'node:path'
import { fileURLToPath as urlToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const HERE = pathDirname(urlToPath(import.meta.url))
/**
 * The `<script setup>` body with comments and string literals removed, so the
 * prose above each call site (which names the very calls under test) cannot
 * match, and a brace inside a string cannot skew the nesting depth.
 */
function setupScript(component: string): string {
  const source = readFileSync(join(HERE, '../app/components', component), 'utf8')
  const block = /<script setup[^>]*>([\s\S]*?)<\/script>/.exec(source)
  if (!block) throw new Error(`${component} has no <script setup> block`)
  return block[1]!
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/`(?:\\.|[^`\\])*`/g, "''")
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, "''")
}

/** Every occurrence of `name(`, as the bracket-nesting depth it sits at. */
function callDepths(script: string, name: string): number[] {
  const depths: number[] = []
  let depth = 0
  for (const match of script.matchAll(/[([{)\]}]|[A-Za-z_$][\w$]*/g)) {
    const token = match[0]
    if (token === '(' || token === '[' || token === '{') depth++
    else if (token === ')' || token === ']' || token === '}') depth--
    else if (token === name && /^\s*\(/.test(script.slice(match.index + token.length))) {
      depths.push(depth)
    }
  }
  return depths
}

/** The text of the sole argument to the sole `name(...)` call. */
function soleCallArgument(script: string, name: string): string {
  const at = script.indexOf(`${name}(`)
  if (at === -1) throw new Error(`no call to ${name}`)
  let depth = 0
  let i = at + name.length
  for (; i < script.length; i++) {
    const ch = script[i]
    if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) break
  }
  return script.slice(at + name.length + 1, i).trim()
}

describe('SettingsZodSection binds the namespace', () => {
  const script = setupScript('SettingsZodSection.vue')

  test('as a reactive source, not as a value read once at setup', () => {
    const argument = soleCallArgument(script, 'useSettingsSection')
    // `props.namespace` is a SNAPSHOT: the composable's namespace watcher has
    // nothing to watch, so the save target never leaves the first section.
    expect(argument).not.toBe('props.namespace')
    expect(argument).toMatch(/^\(\s*\)\s*=>/)
  })
})

describe('ShellPalette resolves the OS skin', () => {
  const script = setupScript('ShellPalette.vue')

  test('once, in setup — never from inside a computed getter', () => {
    // Depth 0 is the script body itself. Anything deeper is inside a call or a
    // block, which for this file means inside `computed(...)`.
    expect(callDepths(script, 'useDsOs')).toEqual([0])
  })
})
