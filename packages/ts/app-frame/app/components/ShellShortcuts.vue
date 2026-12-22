<script setup lang="ts">
// @experimental
/**
 * The keyboard-shortcuts panel, opened by `shell.showShortcuts` (⌘/, from
 * `plugins/shortcuts.client.ts`). Mounted once from `layouts/default.vue`
 * beside the palette.
 *
 * "Active here" is judged against the context snapshot the verb took before
 * opening, with the dispatcher's own precedence (`pickBinding`), so a shared
 * chord shows only the command a press would run. "Elsewhere" holds the rest.
 * Both sections are grouped by where the chord works, display-only rows
 * (`useShortcuts.ts`) included. The dialog is pinned at the top with a fixed
 * height, so filtering never moves it. A command whose chord differs on the
 * other runtime (desktop shell or browser) shows that chord as a muted hint,
 * e.g. "⌘W on desktop".
 */
import { computed, ref, watch } from 'vue'
import { contextKeyOwner } from '../composables/useContributions'
import { keybindingEnv } from '../utils/keybinding'
import { buildShortcutSheet, filterSheet, type SheetRow } from '../utils/shortcutSheet'

const { open, snapshot } = useShortcutsPanel()
const commands = useWindowCommands()
const shortcuts = useShortcuts()
const platform = usePlatform()
// Setup-time, as `ShellPalette` resolves it: `useDsOs()` arms a watcher.
const { os } = useDsOs()

const query = ref('')
watch(open, (value) => {
  if (value) query.value = ''
})

const hint = (chord: string) => chordHint(chord, os.value)
const otherHint = (row: SheetRow) =>
  row.otherRuntime && `${hint(row.otherRuntime.chord)} on ${row.otherRuntime.runtime}`

const sheet = computed(() =>
  buildShortcutSheet({
    commands: commands.value,
    shortcuts: shortcuts.value,
    env: keybindingEnv(os.value),
    snapshot: (key) => snapshot.value.get(key),
    names: {
      module: (id) => platform.experiences.find((m) => m.id === id)?.title,
      keyOwner: contextKeyOwner,
      panel: (id) => platform.panels.find((p) => p.id === id)?.title,
    },
  }),
)
const shown = computed(() => filterSheet(sheet.value, query.value, hint))
const sections = computed(() => [
  { id: 'active', title: 'Active here', groups: shown.value.active },
  { id: 'elsewhere', title: 'Elsewhere', groups: shown.value.elsewhere },
])
const empty = computed(() => shown.value.active.length === 0 && shown.value.elsewhere.length === 0)

// True once the list is scrolled to its foot (or does not scroll), which hides the fade.
const atEnd = ref(false)
function measure(el: HTMLElement) {
  atEnd.value = el.scrollHeight - el.scrollTop - el.clientHeight < 4
}
function onScroll(event: Event) {
  measure(event.currentTarget as HTMLElement)
}
const scroller = ref<HTMLElement | null>(null)
watch(
  [scroller, shown],
  () => {
    if (scroller.value) measure(scroller.value)
  },
  { flush: 'post' },
)
</script>

<template>
  <DsDialogBlur v-model="open" size="lg" anchor="top" label="Keyboard shortcuts">
    <template #header>
      <h2 class="shell-shortcuts__name">Keyboard shortcuts</h2>
      <DsInput
        v-model="query"
        size="sm"
        class="w-full"
        icon="i-lucide-search"
        placeholder="Filter shortcuts"
        aria-label="Filter shortcuts"
        autofocus
        data-shell-shortcuts-filter
      />
    </template>
    <div class="shell-shortcuts" :data-at-end="atEnd">
      <div
        ref="scroller"
        class="shell-shortcuts__scroll"
        data-shell-shortcuts
        @scroll.passive="onScroll"
      >
        <p v-if="empty" class="shell-shortcuts__empty">No shortcuts match.</p>
        <template v-for="section in sections" :key="section.id">
          <section v-if="section.groups.length" :data-shell-shortcuts-section="section.id">
            <h3 class="shell-shortcuts__section">{{ section.title }}</h3>
            <section
              v-for="group in section.groups"
              :key="group.label"
              class="shell-shortcuts__group"
              :data-shell-shortcuts-group="`${section.id}:${group.label}`"
            >
              <h4 class="shell-shortcuts__heading">{{ group.label }}</h4>
              <ul class="shell-shortcuts__rows">
                <li v-for="row in group.rows" :key="row.key" class="shell-shortcuts__row">
                  <span class="shell-shortcuts__title">
                    {{ row.title }}
                    <span v-if="row.note" class="shell-shortcuts__note">{{ row.note }}</span>
                  </span>
                  <span class="shell-shortcuts__chords">
                    <span
                      v-if="row.otherRuntime"
                      class="shell-shortcuts__other"
                      data-shell-shortcuts-other
                    >
                      {{ otherHint(row) }}
                    </span>
                    <UKbd v-for="chord in row.chords" :key="chord">{{ hint(chord) }}</UKbd>
                  </span>
                </li>
              </ul>
            </section>
          </section>
        </template>
      </div>
    </div>
  </DsDialogBlur>
</template>

<style scoped>
/* A fixed height: filtering shrinks the list, not the dialog. */
.shell-shortcuts {
  position: relative;
  height: min(60vh, 520px);
}

/* A fade at the foot while more rows lie below it. */
.shell-shortcuts::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 32px;
  background: linear-gradient(to bottom, transparent, var(--ds-bg-elevated));
  pointer-events: none;
  transition: opacity 120ms ease-out;
}

.shell-shortcuts[data-at-end='true']::after {
  opacity: 0;
}

.shell-shortcuts__scroll {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: 100%;
  overflow-y: auto;
  padding-bottom: 24px;
}

.shell-shortcuts__name {
  margin: 0 0 8px;
  color: var(--ds-text-primary);
  font-size: 13px;
  font-weight: 600;
}

.shell-shortcuts__section {
  margin: 0 0 4px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--ds-border);
  color: var(--ds-text-primary);
  font-size: 13px;
  font-weight: 650;
}

.shell-shortcuts__group {
  margin-bottom: 8px;
}

/* Sticky, so a row scrolled into view always sits under its group's name. */
.shell-shortcuts__heading {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 0;
  padding: 4px 6px;
  background: var(--ds-bg-elevated);
  color: var(--ds-text-secondary);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.4px;
  text-transform: uppercase;
}

.shell-shortcuts__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}

.shell-shortcuts__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 6px;
  border-radius: var(--ds-radius-control);
}

.shell-shortcuts__row:hover {
  background: var(--ds-bg-hover);
}

.shell-shortcuts__title {
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--ds-text-primary);
  font-size: 13px;
}

.shell-shortcuts__note {
  color: var(--ds-text-muted);
  font-size: 11px;
}

.shell-shortcuts__other {
  color: var(--ds-text-muted);
  font-size: 11px;
}

.shell-shortcuts__chords {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}

.shell-shortcuts__empty {
  margin: 0;
  color: var(--ds-text-muted);
  font-size: 13px;
}
</style>
