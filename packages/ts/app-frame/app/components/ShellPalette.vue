<script setup lang="ts">
// Adapter over `DsCommandPalette` — keeps the layout's `v-model:open`
// contract stable while delegating filtering + keyboard nav to the D
// component. Builds `DsMenuGroup[]` from the nav/command registries and
// maintains a key->run map so `@select` can dispatch the chosen item.
//
// Of the shell's own groups, only "Commands" carries a hint:
// `command.keybinding` -> `chordHint(...)` -> `trailingHint`, rendered via
// `UKbd`. The "Go to" group's nav entries stay hint-free. Contributed rows
// carry plain-text hints as `trailingText`.
//
// `DsMenuGroup`/`DsMenuItem` (from the `ui` layer's `DsMenu.vue`) are left
// unannotated below (inferred) rather than explicitly imported -- cross-layer
// type imports don't resolve the way component auto-imports do; the shape
// built here matches `{ label?, items: { key, label, trailingHint?, trailingText? } }`.
//
// The palette is scoped to its WINDOW. The command list comes from
// `useWindowCommands()`, not from `usePlatform().commands`: a cross-scope verb
// must not resolve in a focused window, and a focused window's own verbs must
// not resolve in the workbench. See `useShellWindow.ts` for why that is keyed
// rather than left to each webview having its own module singleton.
//
// An experience adds to it while mounted through `contributeCommandPalette`
// (`useCommandPaletteContribution.ts`): its groups come first, then "Go to"
// and "Commands". Its field icon and token sit at the head of the field, and
// ⌫ in an empty field calls the token's `remove`; its placeholder, foot line
// and `look` pass through to `DsCommandPalette`. A contributed row's lead mark
// is a component the contribution carries, rendered here through `#item-lead`.

import {
  resolvePaletteContribution,
  useCommandPaletteContribution,
} from '../composables/useCommandPaletteContribution'

const open = defineModel<boolean>('open', { default: false })
const commands = useWindowCommands()
const nav = useWindowNav()
const router = useRouter()
const capture = useCapture()
const contribution = useCommandPaletteContribution()
const contributed = computed(() => resolvePaletteContribution(contribution.value))

// Command mode reached FROM the capture bar (a leading `>`, or ⌘⇧P) carries
// two things into the palette: the text after the `>` as its starting query,
// and a chip saying which mode this is, since the person arrived from another
// one. Opened directly, `capture.state.query` is null: no seed
// and no chip.
const fromCapture = computed(() => capture.state.query !== null)
const query = ref('')

// POST flush: `DsCommandPalette` clears its own query when it opens, from a
// pre-flush watch of its own, so a seed written any earlier is wiped before
// anything is filtered on it.
watch(
  open,
  (value) => {
    if (value) query.value = capture.state.query ?? ''
  },
  { flush: 'post' },
)
const { os } = useDsOs()

const runners = computed(() => {
  const map = new Map<string, () => void | Promise<void>>()
  for (const item of nav.value) {
    map.set(`nav:${item.to}`, () => {
      void router.push(item.to)
    })
  }
  // No hardcoded Settings row: `shell.openSettings` (from
  // `plugins/surfaces.client.ts`) is a registered command, so it arrives through
  // `commands` below like every other verb and is absent in a window that does
  // not have it (the settings window itself).
  for (const command of commands.value) {
    map.set(command.id, () => command.run('palette'))
  }
  for (const [key, run] of contributed.value.runners) map.set(key, run)
  return map
})

// A group with no rows (a window with no nav, say) draws no heading.
const groups = computed(() =>
  [
    ...contributed.value.groups,
    {
      label: 'Go to',
      items: [
        ...nav.value.map((item) => ({
          key: `nav:${item.to}`,
          label: `Go to ${item.label}`,
        })),
      ],
    },
    {
      label: 'Commands',
      items: commands.value.map((command) => ({
        key: command.id,
        label: command.title,
        trailingHint: command.keybinding ? chordHint(command.keybinding, os.value) : undefined,
      })),
    },
  ].filter((group) => group.items.length > 0),
)

function removeToken() {
  contribution.value?.token?.remove()
}

// The × unmounts with its token, so focus goes back to the field's input.
function removeTokenByClick(event: MouseEvent) {
  const field = (event.currentTarget as HTMLElement).closest('.ds-command-palette__field')
  removeToken()
  field?.querySelector('input')?.focus()
}

async function onSelect(key: string) {
  // A select is not a dismissal. Said before the verb runs, so the palette's
  // own `open = false` on select closes the surface rather than bouncing back
  // to the capture bar — and so a verb that moves the surface itself (the
  // shell's own ⌘K verbs) still sees the surface the person chose from.
  capture.commandChosen()
  const run = runners.value.get(key)
  if (run) await run()
}
</script>

<template>
  <DsCommandPalette
    v-model="open"
    v-model:query="query"
    :groups="groups"
    :placeholder="contribution?.placeholder"
    :look="contribution?.look"
    @select="onSelect"
    @backspace-empty="removeToken"
  >
    <template v-if="fromCapture" #lead>
      <div class="shell-palette__lead">
        <span class="shell-palette__lead-mode">Commands</span>
        <span class="shell-palette__lead-hint">
          <DsKbd>⎋</DsKbd>
          back
        </span>
      </div>
    </template>
    <template v-if="contribution?.token || contribution?.fieldIcon" #field-lead>
      <UIcon
        v-if="contribution.fieldIcon"
        :name="contribution.fieldIcon"
        class="shell-palette__field-icon"
      />
      <span v-if="contribution.token" class="shell-palette__token" data-shell-palette-token>
        {{ contribution.token.label }}
        <button
          type="button"
          class="shell-palette__token-x"
          :aria-label="contribution.token.removeLabel"
          @click="removeTokenByClick"
        >
          <UIcon name="i-lucide-x" />
        </button>
      </span>
    </template>
    <template v-if="contributed.leads.size > 0" #item-lead="{ item }">
      <component
        :is="contributed.leads.get(item.key)!.component"
        v-if="contributed.leads.has(item.key)"
        v-bind="contributed.leads.get(item.key)!.props"
      />
    </template>
    <template v-if="contribution?.foot" #foot>{{ contribution.foot }}</template>
  </DsCommandPalette>
</template>

<style scoped>
.shell-palette__lead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px;
}

.shell-palette__lead-mode {
  color: var(--ds-text-secondary);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.4px;
  text-transform: uppercase;
}

.shell-palette__lead-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--ds-text-dim);
  font-size: 10px;
}

.shell-palette__field-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--ds-text-muted);
}

.shell-palette__token {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  padding: 1px 4px 1px 8px;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-accent-wash);
  color: var(--ds-accent-text);
  font-size: 12px;
  white-space: nowrap;
}

.shell-palette__token-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: var(--ds-radius-pill);
  color: inherit;
}

.shell-palette__token-x:hover {
  background: var(--ds-bg-hover);
}
</style>
