/**
 * The chrome gates, and the one property that matters most about them: a host
 * that declares nothing renders today's frame.
 *
 * Every product shares the layout these flags gate, so "absent ⇒ today" is
 * what lets a region move at all. Every case below is either that property or
 * the merge that lets one product opt into one gate without touching the other
 * five.
 *
 * `useAppConfig` reaches the composable as a Nuxt auto-import — a free
 * identifier resolved off `globalThis` at call time — so it is installed here
 * and the composable runs unmodified, the same way
 * `useExperienceStripWindow.test.ts` installs `useState`.
 */
import { afterEach, describe, expect, test } from 'vitest'
import {
  resolveShellChrome,
  resolveShellRegions,
  SHELL_CHROME_DEFAULTS,
  useShellChrome,
  useShellRegions,
  useWindowActive,
  type ShellChromeConfig,
} from '../app/composables/useShellChrome'

const globals = globalThis as Record<string, unknown>

/** Boot a host whose `appConfig.shell.chrome` is this. */
function atAppConfig(config: unknown): void {
  globals.useAppConfig = () => config
}

afterEach(() => {
  delete globals.useAppConfig
})

describe('the defaults are today', () => {
  test('every gate names the shape the frame had before the gates existed', () => {
    expect(SHELL_CHROME_DEFAULTS).toEqual({
      titlebar: 'stacked',
      sidebar: 'rail',
      aux: 'dock',
      statusbar: 'full',
      stage: 'flat',
      material: false,
    })
  })

  test('a host with no `shell` branch at all resolves to them', () => {
    expect(resolveShellChrome(undefined)).toEqual(SHELL_CHROME_DEFAULTS)
  })

  test('an empty declaration resolves to them too', () => {
    expect(resolveShellChrome({})).toEqual(SHELL_CHROME_DEFAULTS)
  })
})

describe('a declaration merges field by field', () => {
  test('one opted-in region leaves the other five at today', () => {
    expect(resolveShellChrome({ stage: 'inset' })).toEqual({
      ...SHELL_CHROME_DEFAULTS,
      stage: 'inset',
    })
  })

  test('every statusbar level is honoured, quiet and off alike', () => {
    expect(resolveShellChrome({ statusbar: 'quiet' }).statusbar).toBe('quiet')
    expect(resolveShellChrome({ statusbar: 'off' }).statusbar).toBe('off')
    expect(resolveShellChrome({ statusbar: 'full' }).statusbar).toBe('full')
  })

  test('`material: true` is honoured beside an untouched titlebar', () => {
    const resolved = resolveShellChrome({ material: true })
    expect(resolved.material).toBe(true)
    expect(resolved.titlebar).toBe('stacked')
  })

  test('three declared gates leave the other three at their defaults', () => {
    const declared: ShellChromeConfig = {
      titlebar: 'merged',
      sidebar: 'source-list',
      statusbar: 'quiet',
    }
    expect(resolveShellChrome(declared)).toEqual({
      titlebar: 'merged',
      sidebar: 'source-list',
      aux: 'dock',
      statusbar: 'quiet',
      stage: 'flat',
      material: false,
    })
  })

  test('a declaration may still turn on every gate at once', () => {
    const declared: Required<ShellChromeConfig> = {
      titlebar: 'merged',
      sidebar: 'source-list',
      aux: 'inspector',
      statusbar: 'off',
      stage: 'inset',
      material: true,
    }
    expect(resolveShellChrome(declared)).toEqual(declared)
  })
})

describe('a value outside the vocabulary falls back rather than reaching the DOM', () => {
  test('a misspelt enum resolves to that gate default', () => {
    const resolved = resolveShellChrome({ sidebar: 'sourcelist' } as unknown as ShellChromeConfig)
    expect(resolved.sidebar).toBe('rail')
  })

  test('a non-boolean in a boolean gate resolves to that gate default', () => {
    const resolved = resolveShellChrome({ material: 1 } as unknown as ShellChromeConfig)
    expect(resolved.material).toBe(false)
  })

  test('the boolean the statusbar gate used to take is no longer in its vocabulary', () => {
    const resolved = resolveShellChrome({ statusbar: false } as unknown as ShellChromeConfig)
    expect(resolved.statusbar).toBe('full')
  })

  test('an explicit `undefined` is an absent field, not an unset gate', () => {
    const resolved = resolveShellChrome({ titlebar: undefined, aux: 'inspector' })
    expect(resolved.titlebar).toBe('stacked')
    expect(resolved.aux).toBe('inspector')
  })
})

describe('useShellChrome reads appConfig', () => {
  test('a host with no `shell` key gets the defaults', () => {
    atAppConfig({ product: { name: 'Workbench' } })
    expect(useShellChrome().value).toEqual(SHELL_CHROME_DEFAULTS)
  })

  test('a host with a `shell` branch but no `chrome` gets the defaults', () => {
    atAppConfig({ shell: { experienceStrip: true } })
    expect(useShellChrome().value).toEqual(SHELL_CHROME_DEFAULTS)
  })

  test("a host's declared chrome wins, field by field", () => {
    atAppConfig({ shell: { experienceStrip: true, chrome: { aux: 'inspector', material: true } } })
    expect(useShellChrome().value).toEqual({
      ...SHELL_CHROME_DEFAULTS,
      aux: 'inspector',
      material: true,
    })
  })
})

describe('useWindowActive', () => {
  test('a host that did not ask for a source list wires nothing and reads active', () => {
    // No component instance is mounted here: `onMounted` outside one would warn
    // and never fire, so the disabled path returning before it is what makes
    // the gate free for every product that never turns it on.
    expect(useWindowActive(false).value).toBe(true)
  })
})

describe('the title bar profile', () => {
  test('no profile is the workbench: every window region but the readouts', () => {
    expect(resolveShellRegions(undefined)).toEqual({
      leading: true,
      identity: false,
      path: true,
      strip: true,
      status: false,
      activity: false,
      settings: false,
      subFunctions: true,
      layoutControl: true,
      scopeDots: true,
      browse: true,
      vaultChooser: true,
    })
  })

  test('an unknown preset falls back to the workbench', () => {
    expect(resolveShellRegions({ preset: 'sideways' as never })).toEqual(
      resolveShellRegions(undefined),
    )
  })

  test('single-experience swaps the switcher, path and strip for the readouts', () => {
    expect(resolveShellRegions({ preset: 'single-experience' })).toEqual({
      leading: false,
      identity: true,
      path: false,
      strip: false,
      status: true,
      activity: true,
      settings: true,
      subFunctions: false,
      layoutControl: false,
      scopeDots: false,
      browse: false,
      vaultChooser: false,
    })
  })

  test('single-experience drops the Browse column and the vault chooser, and a product can bring them back', () => {
    const one = resolveShellRegions({ preset: 'single-experience' })
    expect(one.browse).toBe(false)
    expect(one.vaultChooser).toBe(false)
    const back = resolveShellRegions({
      preset: 'single-experience',
      regions: { browse: true, vaultChooser: true },
    })
    expect(back.browse).toBe(true)
    expect(back.vaultChooser).toBe(true)
  })

  test('the workbench can switch the Browse column off on its own', () => {
    const w = resolveShellRegions({ regions: { browse: false } })
    expect(w.browse).toBe(false)
    expect(w.vaultChooser).toBe(true)
  })

  test('a region override can turn a new region back on', () => {
    const regions = resolveShellRegions({
      preset: 'single-experience',
      regions: { subFunctions: true },
    })
    expect(regions.subFunctions).toBe(true)
    expect(regions.layoutControl).toBe(false)
  })

  test('a region override wins over the preset; a non-boolean is ignored', () => {
    const regions = resolveShellRegions({
      preset: 'single-experience',
      regions: { settings: false, path: true, status: 'yes' as never },
    })
    expect(regions.settings).toBe(false)
    expect(regions.path).toBe(true)
    expect(regions.status).toBe(true)
  })

  test('useShellRegions reads appConfig.shell.chrome.profile', () => {
    atAppConfig({ shell: { chrome: { profile: { preset: 'single-experience' } } } })
    expect(useShellRegions().value.identity).toBe(true)
  })
})

describe('the status bar default follows the preset', () => {
  test('workbench keeps the full bar', () => {
    expect(resolveShellChrome({ profile: { preset: 'workbench' } }).statusbar).toBe('full')
  })

  test('single-experience defaults to off', () => {
    expect(resolveShellChrome({ profile: { preset: 'single-experience' } }).statusbar).toBe('off')
  })

  test('an explicit statusbar wins over the preset default', () => {
    const resolved = resolveShellChrome({
      statusbar: 'quiet',
      profile: { preset: 'single-experience' },
    })
    expect(resolved.statusbar).toBe('quiet')
  })

  test('an unknown preset falls back to the workbench default', () => {
    const resolved = resolveShellChrome({ profile: { preset: 'sideways' as never } })
    expect(resolved.statusbar).toBe('full')
  })
})
