<script setup lang="ts">
// @experimental
/**
 * Settings ▸ Keyboard shortcuts: every command with its chords, where they work
 * and what they conflict with, and the controls to change them. A change is
 * saved through `useKeybindingOverrides()` and applies at once in every window.
 *
 * On the desktop, Settings is a window of its own that has few commands, so a
 * surface window lists the workbench's instead of its own.
 */
import { computed, nextTick, ref } from 'vue'
import { contextKeyOwner } from '../composables/useContributions'
import {
  loadKeybindingOverrides,
  useKeybindingOverrides,
} from '../composables/useKeybindingOverrides'
import { MAIN_SHELL_WINDOW_ID, resolveWindowCommands } from '../composables/useShellWindow'
import { keybindingEnv } from '../utils/keybinding'
import { chordIdentity } from '../utils/keybindingPick'
import {
  buildShortcutRows,
  filterShortcutRows,
  unknownOverrides,
  type ShortcutRow,
} from '../utils/shortcutRows'

const platform = usePlatform()
const shellWindow = useShellWindow()
const windowCommands = useWindowCommands()
const { os } = useDsOs()
const { overrides, error, set, reset } = useKeybindingOverrides()
// The boot read may have failed, and this is where a person sees that.
void loadKeybindingOverrides()

const commands = computed(() =>
  shellWindow.value.mode === 'surface'
    ? resolveWindowCommands(
        platform.commands,
        { id: MAIN_SHELL_WINDOW_ID, mode: 'workbench' },
        keybindingEnv(os.value),
        overrides.value,
      )
    : windowCommands.value,
)
const rows = computed(() =>
  buildShortcutRows({
    commands: commands.value,
    os: os.value,
    names: {
      module: (id) => platform.experiences.find((m) => m.id === id)?.title,
      keyOwner: contextKeyOwner,
      panel: (id) => platform.panels.find((p) => p.id === id)?.title,
    },
  }),
)
const hint = (chord: string) => chordHint(chord, os.value)
const query = ref('')
const shown = computed(() => filterShortcutRows(rows.value, query.value, hint))
const unknown = computed(() => unknownOverrides(overrides.value, commands.value))

const recorder = useChordRecorder(os)
const recordingId = ref<string>()
const isRecording = (row: ShortcutRow) => recorder.recording.value && recordingId.value === row.id

/** The save of the last recorded chord, which an added one has to follow. */
let saving: Promise<unknown> = Promise.resolve()
/** Take the next key press as `row`'s only chord, or as one more. */
function record({ id }: ShortcutRow, mode: 'replace' | 'add') {
  recorder.start((chord) => {
    saving = saving.then(() => {
      // Read now, not at the click: an earlier save may have changed the chords since.
      const chords = rows.value.find((row) => row.id === id)?.chords ?? []
      const identity = chordIdentity(chord, os.value)
      const twin = chords.findIndex((c) => chordIdentity(c, os.value) === identity)
      if (mode === 'replace') return set(id, [chord])
      // A press the command already has keeps its place, so the primary chord does not change.
      return set(id, twin === -1 ? [...chords, chord] : chords.with(twin, chord))
    })
  })
  // Set after `start`, which ends a session on another row.
  recordingId.value = id
}

const list = ref<HTMLElement | null>(null)
/** Go back to the default, and keep the keyboard on the row: its Reset button goes away. */
async function restore(row: ShortcutRow) {
  if (!(await reset(row.id))) return
  await nextTick()
  const element = [...(list.value?.children ?? [])].find(
    (el) => (el as HTMLElement).dataset.shortcutRow === row.id,
  )
  element?.querySelector('button')?.focus()
}

const conflictText = (row: ShortcutRow) =>
  row.conflicts.map(({ chord, title }) => `${hint(chord)} is also ${title}`).join('. ')
</script>

<template>
  <div class="keybindings" data-settings-section-body="keybindings">
    <h4 class="keybindings__title">Keyboard shortcuts</h4>
    <p class="keybindings__hint">
      Change a command's shortcut, add another, or remove it. The first one shows in menus.
    </p>

    <DsInput
      v-model="query"
      size="sm"
      class="w-full"
      icon="i-lucide-search"
      placeholder="Filter by command or shortcut"
      aria-label="Filter shortcuts"
      data-shortcut-filter
    />

    <p v-if="error" class="keybindings__error" role="alert">
      Your shortcuts could not be loaded or saved. Nothing was changed. ({{
        error instanceof Error ? error.message : error
      }})
    </p>

    <ul ref="list" class="keybindings__rows">
      <li v-for="row in shown" :key="row.id" class="keybindings__row" :data-shortcut-row="row.id">
        <span class="keybindings__command">
          <span>{{ row.title }}</span>
          <span class="keybindings__where" :title="row.clause">{{ row.context }}</span>
          <span v-if="row.conflicts.length" class="keybindings__conflict" data-shortcut-conflict>
            <DsBadge status="warning">Conflict</DsBadge>
            {{ conflictText(row) }}
          </span>
        </span>

        <span v-if="isRecording(row)" class="keybindings__recording" role="status">
          {{
            recorder.rejected.value
              ? 'That key cannot be a shortcut. Try another.'
              : 'Press the keys. Esc cancels.'
          }}
        </span>
        <span v-else class="keybindings__chords">
          <DsKbd v-for="chord in row.chords" :key="chord">{{ hint(chord) }}</DsKbd>
          <span v-if="row.chords.length === 0" class="keybindings__where">None</span>
        </span>

        <span class="keybindings__actions">
          <DsIconButton
            icon="i-lucide-pencil"
            :ariaLabel="`Change the shortcut of ${row.title}`"
            title="Change"
            data-shortcut-change
            @click="record(row, 'replace')"
          />
          <DsIconButton
            icon="i-lucide-plus"
            :ariaLabel="`Add a shortcut to ${row.title}`"
            title="Add another"
            data-shortcut-add
            @click="record(row, 'add')"
          />
          <DsIconButton
            icon="i-lucide-x"
            :ariaLabel="`Remove the shortcut of ${row.title}`"
            title="Remove"
            :disabled="row.chords.length === 0"
            data-shortcut-remove
            @click="set(row.id, [])"
          />
          <DsIconButton
            v-if="row.customized"
            icon="i-lucide-rotate-ccw"
            :ariaLabel="`Reset the shortcut of ${row.title}`"
            title="Reset to the default"
            data-shortcut-reset
            @click="restore(row)"
          />
        </span>
      </li>
    </ul>
    <p v-if="shown.length === 0" class="keybindings__hint">No commands match.</p>

    <section v-if="unknown.length" data-shortcut-unknown>
      <h4 class="keybindings__title">Saved for commands that are not here</h4>
      <p class="keybindings__hint">
        The command was removed, or only exists while its page is open.
      </p>
      <ul class="keybindings__rows">
        <li v-for="id in unknown" :key="id" class="keybindings__row">
          <span class="keybindings__command">{{ id }}</span>
          <span class="keybindings__chords">
            <DsKbd v-for="chord in overrides[id]" :key="chord">{{ hint(chord) }}</DsKbd>
          </span>
          <DsIconButton icon="i-lucide-trash-2" :ariaLabel="`Forget ${id}`" @click="reset(id)" />
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.keybindings__title {
  margin: 0 0 4px;
  color: var(--ds-text-primary);
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.1px;
}

.keybindings__hint {
  margin: 0 0 14px;
  color: var(--ds-text-label);
  font-size: 11.5px;
  line-height: 1.5;
}

.keybindings__error {
  margin: 10px 0 0;
  color: var(--ds-status-error-ink);
  font-size: 12px;
}

.keybindings__rows {
  margin: 10px 0 18px;
  padding: 0;
  list-style: none;
}

.keybindings__row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--ds-border-subtle);
  color: var(--ds-text-primary);
  font-size: 13px;
}

.keybindings__command {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}

.keybindings__where {
  color: var(--ds-text-muted);
  font-size: 11px;
}

.keybindings__conflict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  color: var(--ds-text-secondary);
  font-size: 11.5px;
}

.keybindings__chords {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
}

.keybindings__recording {
  color: var(--ds-text-secondary);
  font-size: 12px;
}

/* Room for all four buttons, so a row does not shift when Reset appears. */
.keybindings__actions {
  display: inline-flex;
  gap: 4px;
  flex: 0 0 124px;
}
</style>
