// The deprecated `D` names. Components are registered a second time by a `components:extend` hook.
// The composable, utility and CSS aliases are generated files, which must match their sources.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { oldName, upToDate } from '../scripts/generate-compat.mjs'
import { addOldComponentNames, type LayerComponent } from '../compat/oldComponentNames'
import * as headless from '../src/index'

const root = join(import.meta.dirname, '..')
const dir = join(root, 'app', 'components')
const component = (pascalName: string, filePath = join(dir, `${pascalName}.vue`)) => ({
  pascalName,
  kebabName: pascalName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase(),
  filePath,
})

describe('addOldComponentNames', () => {
  test('registers each Ds component of the layer under its old name', () => {
    const components: LayerComponent[] = [component('DsButton'), component('DsSchemaForm')]
    addOldComponentNames(components)
    expect(components.map((c) => c.pascalName)).toEqual([
      'DsButton',
      'DsSchemaForm',
      'DButton',
      'DSchemaForm',
    ])
    const old = components.find((c) => c.pascalName === 'DButton')!
    expect(old.kebabName).toBe('d-button')
    expect(old.filePath).toBe(join(dir, 'DsButton.vue'))
  })

  test("finds the layer on Windows, where only Nuxt's paths use `/`", () => {
    const components: LayerComponent[] = [
      component('DsButton', 'C:/app/ui/components/DsButton.vue'),
      component('DsOther', 'C:/app/ui/components-of-the-app/DsOther.vue'),
    ]
    addOldComponentNames(components, 'C:\\app\\ui\\components')
    expect(components.map((c) => c.pascalName)).toEqual(['DsButton', 'DsOther', 'DButton'])
  })

  test('leaves a component of the app, and an existing old name, alone', () => {
    const components: LayerComponent[] = [
      component('DsCard'),
      component('DCard', '/app/components/DCard.vue'),
      component('DsOwn', '/app/components/DsOwn.vue'),
    ]
    addOldComponentNames(components)
    expect(components.map((c) => c.pascalName)).toEqual(['DsCard', 'DCard', 'DsOwn'])
  })
})

describe('the generated aliases', () => {
  test('are up to date with the sources', () => {
    expect(upToDate()).toBe(true)
  })

  test('map a new name back to the one it replaced', () => {
    expect(oldName('DsGridColumn')).toBe('DGridColumn')
    expect(oldName('useDsTheme')).toBe('useDTheme')
    expect(oldName('dsGridFits')).toBe('dGridFits')
    expect(oldName('DS_SCHEMA_FORM')).toBe('D_SCHEMA_FORM')
    expect(oldName('useAppearance')).toBeNull()
  })

  test('the old value is the new value', () => {
    expect(headless.dGridFits).toBe(headless.dsGridFits)
    expect(headless.D_SCHEMA_FORM).toBe(headless.DS_SCHEMA_FORM)
  })

  test('the stylesheet aliases a token by reading it', () => {
    const css = readFileSync(join(root, 'app/assets/css/compat-d.css'), 'utf8')
    expect(css).toContain('--d-bg-base: var(--ds-bg-base);')
    expect(css).toContain('--d-accent: var(--ds-accent);')
  })
})
