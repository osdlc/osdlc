// Regression guard: every Nuxt UI form control defaults to the neutral,
// outline chrome this design system uses.
//
// Nuxt UI ships `color: 'primary'` as the default for the whole input family,
// which paints an indigo focus ring. The neutral default lives in this layer's
// app config, not as a pin on the `D*` wrappers, so a raw `UTextarea` /
// `USelectMenu` / … outside a wrapper gets it too.
//
// Asserted as a real object, not as file text: `app.config.ts` exports a plain
// object with no runtime dependency on Nuxt, so importing it here yields the
// exact object Nuxt would receive.
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AppConfigInput } from 'nuxt/schema'
import appConfig from '../app/app.config'

// Compile-time only. app.config.ts carries no type syntax of its own (see the
// note there), so this is where `bun run typecheck` proves it still has the
// shape Nuxt accepts.
const _shape: AppConfigInput = appConfig
void _shape

// The app-config key each control reads, paired with the component file that
// reads it. Nuxt UI resolves a control's defaults from
// `appConfig.ui[key].defaultVariants` (runtime/composables/useComponentProps),
// so a key that no component reads is a silently dead entry — the second test
// below pins each one to its reader in the installed package.
const FORM_CONTROLS: Record<string, string> = {
  input: 'Input.vue',
  textarea: 'Textarea.vue',
  select: 'Select.vue',
  selectMenu: 'SelectMenu.vue',
  inputMenu: 'InputMenu.vue',
  inputNumber: 'InputNumber.vue',
}

type AppConfig = {
  ui: Record<
    string,
    {
      defaultVariants?: Record<string, string>
      variants?: {
        variant?: Record<string, string>
        active?: Record<string, Record<string, string>>
      }
      slots?: Record<string, string>
    }
  >
}

// Controls whose `outline` fill this layer overrides, and the family each
// one belongs to: `plain` has no baked `disabled:bg-default` of its own
// (input/textarea/inputMenu/inputNumber all extend `input`'s theme
// unchanged); `select` bakes one in at the library's own build step and
// `selectMenu` inherits it unmodified — see app.config.ts's comment.
const CONTROL_FILL_FAMILY: Record<string, 'plain' | 'select'> = {
  input: 'plain',
  textarea: 'plain',
  select: 'select',
  selectMenu: 'select',
  inputMenu: 'plain',
  inputNumber: 'plain',
}

// Overlay-panel keys whose `content` slot this layer moves off the page
// ground. `select`/`selectMenu`/`inputMenu` carry both a control fill (their
// own field chrome) and a content fill (their dropdown), the rest only the
// content fill.
const OVERLAY_CONTENT_KEYS = [
  'select',
  'selectMenu',
  'inputMenu',
  'modal',
  'popover',
  'slideover',
  'drawer',
  'tooltip',
  'dropdownMenu',
]

async function loadAppConfig(): Promise<AppConfig> {
  return appConfig as AppConfig
}

describe('@determined/ui app config', () => {
  // Nuxt collects a layer's app config from that layer's srcDir, which is
  // `app/` in Nuxt 4. At the package root the file is silently inert: no
  // consumer's generated .nuxt/app.config.mjs merges it. A path test is the
  // only guard: the value assertions below all pass on an inert file.
  it('lives in the layer srcDir, where consumers merge it', () => {
    expect(existsSync(join(import.meta.dirname, '../app/app.config.ts'))).toBe(true)
    expect(existsSync(join(import.meta.dirname, '../app.config.ts'))).toBe(false)
  })

  it('defaults every form control to neutral/outline', async () => {
    const config = await loadAppConfig()

    // Positive anchor: proves the real app config loaded, so the assertions
    // below cannot pass on an empty object.
    expect(config.ui.colors).toMatchObject({ primary: 'indigo', neutral: 'zinc' })
    expect(config.ui.tabs?.defaultVariants).toEqual({ variant: 'link' })

    for (const key of Object.keys(FORM_CONTROLS)) {
      expect(config.ui[key]?.defaultVariants).toEqual({
        color: 'neutral',
        variant: 'outline',
      })
    }
  })

  it('names the keys the installed Nuxt UI components actually read', async () => {
    const config = await loadAppConfig()

    for (const [key, file] of Object.entries(FORM_CONTROLS)) {
      const path = fileURLToPath(import.meta.resolve(`@nuxt/ui/components/${file}`))
      const source = readFileSync(path, 'utf8')
      // Anchor: the file resolved is a real Nuxt UI control, not an empty read.
      expect(source).toContain('useComponentProps(')
      expect(source).toContain(`appConfig.ui?.${key}`)
      expect(Object.keys(config.ui)).toContain(key)
    }
  })

  it('leaves the D* wrappers pinning no color or variant of their own', () => {
    for (const file of ['DInput.vue', 'DSelect.vue']) {
      const source = readFileSync(join(import.meta.dirname, `../app/components/${file}`), 'utf8')
      const template = source.slice(source.indexOf('<template>'))
      // Anchor: the wrapper still renders its Nuxt UI control and still passes
      // size through, so the absence below is a removed pin, not a moved tag.
      expect(template).toContain(':size="size"')
      expect(template).not.toContain('color=')
      expect(template).not.toContain('variant=')
    }
  })

  // Nuxt UI's `outline` variant and every overlay's `content` slot default to
  // `bg-default` (the page ground), so a raw control would match the
  // modal/popover behind it. These assert the fix lands on the intended
  // rung and never regresses back onto the ground colour.
  it("moves every form control's outline fill off the page ground, onto bg-muted", async () => {
    const config = await loadAppConfig()

    for (const [key, family] of Object.entries(CONTROL_FILL_FAMILY)) {
      const outline = config.ui[key]?.variants?.variant?.outline
      expect(outline, `ui.${key}.variants.variant.outline`).toBeDefined()
      expect(outline).toContain('bg-muted')
      expect(outline).not.toContain('bg-default')
      if (family === 'select') {
        // select/selectMenu additionally bake a `disabled:bg-default` into
        // their outline variant at the library's own build step.
        expect(outline).toContain('disabled:bg-muted')
        expect(outline).not.toContain('disabled:bg-default')
      }
    }
  })

  it("moves every overlay panel's content fill off the page ground, onto bg-elevated", async () => {
    const config = await loadAppConfig()

    for (const key of OVERLAY_CONTENT_KEYS) {
      const content = config.ui[key]?.slots?.content
      expect(content, `ui.${key}.slots.content`).toBeDefined()
      expect(content).toContain('bg-elevated')
      expect(content).not.toContain('bg-default')
    }
  })

  // Nuxt UI paints an anchored panel's pointer with `fill-bg` (`--ui-bg`,
  // the page ground). Left alone, a popover/tooltip/dropdown/select panel
  // now sitting on `bg-elevated` would point with a page-ground triangle.
  it("moves every overlay panel's arrow fill onto bg-elevated too", async () => {
    const config = await loadAppConfig()

    for (const key of OVERLAY_CONTENT_KEYS) {
      const arrow = config.ui[key]?.slots?.arrow
      expect(arrow, `ui.${key}.slots.arrow`).toBeDefined()
      expect(arrow).toContain('--ui-bg-elevated')
    }
  })

  // A panel's content moving onto bg-elevated also swallows its own item
  // highlight, which Nuxt UI paints from that same rung
  // (`before:bg-elevated`/`before:bg-elevated/50`). These pin the restated
  // highlight onto `bg-accented`, the rung DMenu uses for its own rows.
  it("restates select/selectMenu/inputMenu's item highlight on bg-accented", async () => {
    const config = await loadAppConfig()

    for (const key of ['select', 'selectMenu', 'inputMenu']) {
      const item = config.ui[key]?.slots?.item
      expect(item, `ui.${key}.slots.item`).toBeDefined()
      expect(item).toContain('bg-accented')
      expect(item).not.toContain('bg-elevated')
    }
  })

  it("restates dropdownMenu's item highlight on bg-accented", async () => {
    const config = await loadAppConfig()

    const active = config.ui.dropdownMenu?.variants?.active
    expect(active?.true?.item, 'ui.dropdownMenu.variants.active.true.item').toBe(
      'before:bg-accented',
    )
    expect(active?.false?.item, 'ui.dropdownMenu.variants.active.false.item').toBe(
      'data-highlighted:before:bg-accented data-[state=open]:before:bg-accented',
    )
  })
})
