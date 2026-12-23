<script setup lang="ts">
// @experimental
// `MdToolbar` — the fixed editing bar over a markdown surface: grouped
// command buttons with tooltip + chord hints, a heading-level dropdown, the
// insert menu, and a trailing ellipsis menu that carries the layout's
// `more-actions` ids plus whatever groups a narrow bar collapses
// (`useMdToolbarOverflow` measures and observes; the fit/projection math is
// `mdToolbarOverflow.ts`).
//
// Plumbing: the toolbar is DUMB about the editor — it takes the surface's
// command window (`commands`/`states`/`run` from `useMarkdownCommands`)
// rather than an `EditorView`, so `MdEditorPane` instantiates the composable
// exactly once and a test can drive the bar with plain data. The layout prop is
// declarative and optimistic; `mdFilterToolbarLayout` prunes it against the
// live catalogue every render, so absent ids never leave gaps.
//
// Focus: the plain buttons swallow `mousedown` (as `MdBubbleMenu` does) so a
// click never moves focus off the editor; the dropdown rows cannot — reka
// returns focus to the trigger on close — so `MdEditorPane`'s `run` refocuses
// the editor after every successful dispatch.
//
// Element-anchored dropdowns compose `DsMenu` inside a `UPopover`, and hints
// ride `UTooltip` — the sanctioned idiom per `DsContextMenu.vue`'s header
// in `@osdlc/ui`: Ds components own the surface, Nuxt UI owns the float.
import { computed, reactive, ref } from 'vue'
// Explicit imports, so the module loads outside Nuxt's auto-imports.
import DsIconButton from '@osdlc/ui/app/components/DsIconButton.vue'
import DsKbd from '@osdlc/ui/app/components/DsKbd.vue'
import DsMenu, { type DsMenuGroup } from '@osdlc/ui/app/components/DsMenu.vue'
import DsToolbar from '@osdlc/ui/app/components/DsToolbar.vue'
import type { CommandState, EditorCommand } from '@osdlc/markdown-editor'
import { mdChordHint, mdChordKeys } from '../utils/mdChords'
import {
  MD_TOOLBAR_DEFAULT_LAYOUT,
  mdFilterToolbarLayout,
  type MdToolbarGroup,
} from '../utils/mdToolbarLayout'
import { mdCommandMenuItem, mdOverflowMenuGroups } from '../utils/mdToolbarOverflow'
import { useMdToolbarOverflow } from '../composables/useMdToolbarOverflow'
import type { MarkdownProvider, MdMode } from '../utils/mdTypes'
import MdInsertMenu from './MdInsertMenu.vue'
import MdModeToggle from './MdModeToggle.vue'

const props = withDefaults(
  defineProps<{
    /** Declarative layout, pruned against `commands` on render. */
    layout?: readonly MdToolbarGroup[]
    /** The surface's command window (`useMarkdownCommands`). */
    commands: readonly EditorCommand[]
    /** Active/enabled by id — `aria-pressed` and disabling. */
    states: Record<string, CommandState>
    /** Run a command by id (refuses disabled itself — no pre-check here). */
    run: (id: string) => boolean
    /** Forwarded to `MdInsertMenu` (gates its attachment row); `saveAttachment` also keeps the insert menu alive. */
    provider?: MarkdownProvider
    /** Current mode; when given, the default `#trailing` renders `MdModeToggle`. */
    mode?: MdMode
    /** Modes the default toggle offers. */
    modes?: MdMode[]
    /** Modes the default toggle greys out, keyed to a tooltip reason. */
    modeDisabled?: Partial<Record<MdMode, string>>
  }>(),
  { layout: () => MD_TOOLBAR_DEFAULT_LAYOUT },
)

const emit = defineEmits<{
  'update:mode': [mode: MdMode]
}>()

const { os } = useDsOs()
const hint = (keybinding: string | undefined): string | null => mdChordHint(keybinding, os.value)

// ── Layout ───────────────────────────────────────────────────────────────

const filtered = computed(() =>
  mdFilterToolbarLayout(props.layout, props.commands, {
    keepInsertMenu: typeof props.provider?.saveAttachment === 'function',
  }),
)

// `more-actions` items never render as bar buttons — their ids seed the
// trailing ellipsis menu, which doubles as the overflow target.
const barGroups = computed<MdToolbarGroup[]>(() =>
  filtered.value
    .map((group) => ({
      id: group.id,
      items: group.items.filter((item) => item.kind !== 'more-actions'),
    }))
    .filter((group) => group.items.length > 0),
)
const moreIds = computed<string[]>(() =>
  filtered.value.flatMap((group) =>
    group.items.flatMap((item) => (item.kind === 'more-actions' ? [...item.ids] : [])),
  ),
)

const byId = computed(() => new Map(props.commands.map((command) => [command.id, command])))

// ── Overflow ─────────────────────────────────────────────────────────────
// Measure-then-fit lives in `useMdToolbarOverflow`; the bar only supplies the
// container, the per-group element registry, and the two px constants.

const GAP = 6 // gap-1.5
const RESERVED = 34 // ellipsis trigger (xs button) + its gap

const groupsEl = ref<HTMLElement | null>(null)
const groupEls = new Map<string, HTMLElement>()
function setGroupEl(id: string, el: unknown): void {
  if (el instanceof HTMLElement) groupEls.set(id, el)
  else groupEls.delete(id)
}

const { measuring, visibleCount, collapsed } = useMdToolbarOverflow({
  groups: barGroups,
  container: groupsEl,
  groupEl: (id) => groupEls.get(id),
  gap: GAP,
  reserved: RESERVED,
  triggerAlways: computed(() => moreIds.value.length > 0),
})

const overflowGroups = computed<DsMenuGroup[]>(() =>
  mdOverflowMenuGroups(collapsed.value, moreIds.value, props.commands, props.states, hint),
)

// ── Menus ────────────────────────────────────────────────────────────────

// Popover open state per composite item, keyed `groupId:itemIndex` (`overflow`
// for the ellipsis), so selecting a row can close its own float.
const openMenus = reactive<Record<string, boolean>>({})

function runAndClose(id: string, menuKey: string): void {
  props.run(id)
  openMenus[menuKey] = false
}

function headingMenuGroups(ids: readonly string[]): DsMenuGroup[] {
  const items = ids.flatMap((id) => {
    const command = byId.value.get(id)
    return command ? [mdCommandMenuItem(command, props.states, hint)] : []
  })
  return items.length > 0 ? [{ items }] : []
}

function headingSelected(ids: readonly string[]): string | undefined {
  return ids.find((id) => props.states[id]?.active)
}
</script>

<template>
  <DsToolbar class="md-toolbar" data-testid="md-toolbar">
    <template v-if="$slots.leading" #leading>
      <slot name="leading" />
    </template>

    <div ref="groupsEl" class="flex min-w-0 flex-1 items-center gap-1.5">
      <template v-for="(group, gi) in barGroups" :key="group.id">
        <div
          v-if="measuring || gi < visibleCount"
          :ref="(el) => setGroupEl(group.id, el)"
          class="flex shrink-0 items-center gap-0.5"
          :data-toolbar-group="group.id"
        >
          <template v-for="(item, ii) in group.items" :key="`${group.id}:${ii}`">
            <!-- Plain command button -->
            <UTooltip v-if="item.kind === 'command'" :delay-duration="300">
              <DsIconButton
                :icon="byId.get(item.id)?.icon ?? 'i-lucide-command'"
                :ariaLabel="byId.get(item.id)?.label ?? item.id"
                :aria-pressed="states[item.id]?.active === true"
                intent="ghost"
                size="xs"
                :disabled="states[item.id]?.enabled === false"
                :data-command="item.id"
                @mousedown.prevent
                @click="run(item.id)"
              />
              <template #content>
                <span class="flex items-center gap-1.5 text-xs">
                  {{ byId.get(item.id)?.label ?? item.id }}
                  <!-- Literal "+" between chips, per DsKbd.vue's header. -->
                  <span
                    v-if="mdChordKeys(byId.get(item.id)?.keybinding, os).length > 0"
                    class="inline-flex items-center"
                  >
                    <template
                      v-for="(key, ki) in mdChordKeys(byId.get(item.id)?.keybinding, os)"
                      :key="key"
                    >
                      <span v-if="ki > 0">+</span>
                      <DsKbd :value="key" />
                    </template>
                  </span>
                </span>
              </template>
            </UTooltip>

            <!-- Heading-level dropdown -->
            <UPopover
              v-else-if="item.kind === 'heading-menu'"
              v-model:open="openMenus[`${group.id}:${ii}`]"
            >
              <DsIconButton
                icon="i-lucide-heading"
                ariaLabel="Heading level"
                :aria-pressed="headingSelected(item.ids) !== undefined"
                intent="ghost"
                size="xs"
                data-command="heading-menu"
              />
              <template #content>
                <DsMenu
                  data-testid="md-heading-menu"
                  :groups="headingMenuGroups(item.ids)"
                  :selected-key="headingSelected(item.ids)"
                  @select="(id) => runAndClose(id, `${group.id}:${ii}`)"
                />
              </template>
            </UPopover>

            <!-- Insert menu -->
            <UPopover
              v-else-if="item.kind === 'insert-menu'"
              v-model:open="openMenus[`${group.id}:${ii}`]"
            >
              <DsIconButton
                icon="i-lucide-plus"
                ariaLabel="Insert"
                intent="ghost"
                size="xs"
                data-command="insert-menu"
              />
              <template #content>
                <MdInsertMenu
                  :commands="commands"
                  :run="run"
                  :states="states"
                  :provider="provider"
                  @select="openMenus[`${group.id}:${ii}`] = false"
                />
              </template>
            </UPopover>
          </template>
        </div>
      </template>

      <!-- More actions + overflow -->
      <UPopover v-if="overflowGroups.length > 0" v-model:open="openMenus.overflow">
        <DsIconButton
          icon="i-lucide-ellipsis"
          ariaLabel="More actions"
          intent="ghost"
          size="xs"
          data-command="more-actions"
        />
        <template #content>
          <DsMenu :groups="overflowGroups" @select="(id) => runAndClose(id, 'overflow')" />
        </template>
      </UPopover>
    </div>

    <template v-if="$slots.trailing || mode !== undefined" #trailing>
      <slot name="trailing">
        <MdModeToggle
          v-if="mode !== undefined"
          :model-value="mode"
          :modes="modes"
          :disabled="modeDisabled"
          @update:model-value="emit('update:mode', $event)"
        />
      </slot>
    </template>
  </DsToolbar>
</template>

<style scoped>
/* The catalogue's active state reaches the DOM as `aria-pressed`, and nothing
   else paints it: `DsIconButton` forwards the attribute to `UButton` as a plain
   fallthrough, and neither has a pressed variant. Structural assertions on
   `aria-pressed` pass either way; only a visual check sees the paint.

   A pressed variant on `DsIconButton` would be a design-system decision for
   every `Ds*` consumer, so it stays local. The tokens are the design system's
   active-rail-item treatment. */
.md-toolbar :deep(button[aria-pressed='true']) {
  background: var(--ds-rail-active-bg);
  box-shadow: inset 0 0 0 1px var(--ds-rail-active-ring);
  color: var(--ds-accent-text);
}
</style>
