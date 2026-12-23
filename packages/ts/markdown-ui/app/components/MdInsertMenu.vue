<script setup lang="ts">
// @experimental
// `MdInsertMenu` — the insert ("+") menu body: the catalogue's
// `insert`-group commands — the same group the `/` slash menu lists as its
// insert section, so the two cannot drift. The catalogue's
// `insert.attachment` row shows only when the host's provider can persist a
// file (`provider.saveAttachment`); running it goes through the engine,
// whose `onPickAttachment` (set by `MdEditorPane`) opens the picker and feeds
// the files back as the command payload. Renders standalone or inside
// `MdToolbar`'s popover; a parent popover closes on `select`.
import { computed } from 'vue'
// Explicit imports, so the module loads outside Nuxt's auto-imports.
import DsMenu, { type DsMenuGroup } from '@osdlc/ui/app/components/DsMenu.vue'
import type { CommandState, EditorCommand } from '@osdlc/markdown-editor'
import { mdChordHint } from '../utils/mdChords'
import type { MarkdownProvider } from '../utils/mdTypes'

const props = withDefaults(
  defineProps<{
    /** The surface's command window (`useMarkdownCommands`); filtered to `insert` here. */
    commands: readonly EditorCommand[]
    /** Run a command by id; the surface's `run`. */
    run: (id: string) => boolean
    /** Active/enabled by id; rows grey out on `enabled: false`. */
    states?: Record<string, CommandState>
    /** Gates the `insert.attachment` row via `saveAttachment` presence. */
    provider?: MarkdownProvider
  }>(),
  { states: () => ({}) },
)

const emit = defineEmits<{
  /** A row ran. Parents close on this. */
  select: [id: string]
}>()

const ATTACHMENT_ID = 'insert.attachment'

const { os } = useDsOs()
const canAttach = computed(() => typeof props.provider?.saveAttachment === 'function')
const inserts = computed(() =>
  props.commands.filter(
    (command) => command.group === 'insert' && (command.id !== ATTACHMENT_ID || canAttach.value),
  ),
)

const groups = computed<DsMenuGroup[]>(() => {
  const rows = inserts.value.map((command) => {
    const chord = mdChordHint(command.keybinding, os.value)
    return {
      key: command.id,
      label: command.label,
      disabled: props.states[command.id]?.enabled === false,
      ...(chord === null ? {} : { trailingHint: chord }),
    }
  })
  return rows.length > 0 ? [{ items: rows }] : []
})

function onSelect(key: string): void {
  props.run(key)
  emit('select', key)
}
</script>

<template>
  <div data-testid="md-insert-menu">
    <DsMenu v-if="groups.length > 0" :groups="groups" @select="onSelect" />
    <p v-else class="m-0 px-3 py-2 text-xs text-(--ds-text-muted)">Nothing to insert yet.</p>
  </div>
</template>
