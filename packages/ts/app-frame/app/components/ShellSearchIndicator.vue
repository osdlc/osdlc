<script setup lang="ts">
// @experimental
/**
 * The ghost search control — S3 in `lab-titlebar.html`, and M8's default.
 *
 * Borderless at rest, with the ⌘K hint dropping its box to become a text
 * whisper, so the titlebar keeps exactly one bordered region (the toggle
 * groups). It carries the scope-dot cluster, which is the whole reason it
 * beats a bare magnifier: the control answers "search *what*?" without being
 * opened. In a focused window the cluster is one dot, for free, because the
 * dots come from the path's scope segment and focus already collapses that to
 * one item.
 *
 * Hover expands the flyout, as in the mock (`.slauncher:hover .sfly`), with
 * `:focus-within` added so the keyboard reaches it too — the mock had no
 * keyboard path at all.
 *
 * ⌘K/⌘P are NOT bound here. They are commands in the shared registry, matched
 * by `useKeybindings`. A click opens the palette in commands mode through
 * `useCommandPaletteOpen`; it does not run `shell.commandPalette`, which
 * toggles whichever mode the capture arbiter picks. Per-window palette scoping
 * lives in that registry too (`useWindowCommands`), not in anything this
 * component knows.
 */
import { getCurrentInstance } from 'vue'
import type { PathSegmentDot } from '../composables/useContextPath'

/**
 * One row in the flyout's recent list.
 *
 * @experimental
 */
export interface SearchRecent {
  id: string
  label: string
  detail?: string
  dot?: PathSegmentDot
}

const props = withDefaults(
  defineProps<{
    /** Override the cluster. Omit and the path's scope segment supplies it. */
    dots?: readonly PathSegmentDot[]
    placeholder?: string
    recent?: readonly SearchRecent[]
    /** Chord hint shown as a whisper. Omit and it is the palette's own chord. */
    hint?: string
  }>(),
  {
    dots: undefined,
    placeholder: 'Search the current scope…',
    recent: () => [],
    hint: undefined,
  },
)

const emit = defineEmits<{
  /**
   * Enter in the flyout's field. A host wires search by listening (on the
   * default layout, through its `#titlebar-search` slot); with no listener
   * (the titlebar's default mount) Enter opens the command palette instead and
   * the typed text stays in the field. The palette opens empty: the capture
   * surface has no way to seed command mode's query when opened directly.
   */
  submit: [query: string]
  select: [id: string]
}>()

const scopeDots = useScopeDots()
const regions = useShellRegions()
const dots = computed<readonly PathSegmentDot[]>(() =>
  regions.value.scopeDots ? (props.dots ?? scopeDots.value) : [],
)

const paletteOpen = useCommandPaletteOpen()
const paletteHint = useCommandHint('shell.commandPalette')
const shownHint = computed(() => props.hint ?? paletteHint.value)
const query = ref('')

const instance = getCurrentInstance()

/**
 * Whether the parent bound `@submit`. An emit with no listener is silently
 * dropped, and clearing the field after one loses what was typed. Read from the
 * CURRENT vnode at each call, not once at setup: a parent re-render replaces
 * the vnode, so a listener bound later (or a `v-on` object that changes) counts.
 * The Enter hint reads it at render; a listener change alone does not re-render
 * this component, so the hint catches up at its next render.
 */
function hasSubmitListener(): boolean {
  const vnodeProps = instance?.vnode.props
  return Boolean(vnodeProps?.onSubmit || vnodeProps?.onSubmitOnce)
}

function openPalette() {
  paletteOpen.value = true
}

function onSubmit() {
  const value = query.value.trim()
  if (value.length === 0) return
  if (!hasSubmitListener()) {
    openPalette()
    return
  }
  emit('submit', value)
  query.value = ''
}

// Enter submits, but not the Enter that accepts an IME candidate — that one
// belongs to the composition. `@keydown.enter` cannot say so: Vue's `withKeys`
// reads `event.key` and never `isComposing`. Inlined rather than the ui layer's
// `isImeKeydown` for the reason ShellSurfaceModal gives.
function onEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  onSubmit()
}
</script>

<template>
  <div class="shell-search" data-shell-search>
    <button
      type="button"
      class="shell-search__ghost touch-target"
      data-shell-search-trigger
      :title="
        shownHint ? `Search — hover to expand · ${shownHint} commands` : 'Search — hover to expand'
      "
      aria-label="Search"
      @click="openPalette()"
    >
      <UIcon name="i-lucide-search" class="shell-search__icon" />
      <!-- 6.5px / -2.5px are the launcher's own dot numbers, one step down
           from the path's 7px / -3px. -->
      <ShellScopeDots v-if="dots.length" :dots="dots" :size="6.5" :overlap="2.5" />
      <span v-if="shownHint" class="shell-search__hint">{{ shownHint }}</span>
    </button>

    <div class="shell-search__fly" data-shell-search-flyout>
      <input
        v-model="query"
        class="shell-search__field"
        type="text"
        :placeholder="placeholder"
        data-shell-search-input
        @keydown.enter="onEnter"
      />
      <div class="shell-search__hints">
        <span v-if="shownHint">
          <b>{{ shownHint }}</b>
          commands
        </span>
        <span>
          <b>⌘P</b>
          files
        </span>
        <span>
          <b>↩</b>
          {{ hasSubmitListener() ? 'full search' : 'open palette' }}
        </span>
      </div>
      <div v-if="recent.length" class="shell-search__recent">
        <button
          v-for="item in recent"
          :key="item.id"
          type="button"
          class="shell-search__recent-row"
          :data-shell-search-recent="item.id"
          @click="emit('select', item.id)"
        >
          <ShellScopeDots v-if="item.dot" :dots="[item.dot]" :size="7" />
          <span class="shell-search__recent-label">{{ item.label }}</span>
          <span v-if="item.detail" class="shell-search__recent-detail">{{ item.detail }}</span>
        </button>
      </div>
      <slot name="flyout" />
    </div>
  </div>
</template>

<style scoped>
.shell-search {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  /* The dot ring cuts into the surface the cluster sits on: the panel tier at
     rest, the popover tier (`--ds-bg-elevated`) inside the flyout. */
  --shell-dot-ring: var(--ds-bg-panel);
}

/* `.s-ghost{height:24px;padding:0 7px;border-radius:6px;
   border:1px solid transparent;color:#8e8e96}` — the height through the bar's
   own control token, which only a merged titlebar declares (28px, );
   the mock's 24px is the fallback every other bar still renders at. */
.shell-search__ghost {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: var(--shell-titlebar-control-h, 24px);
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--ds-radius-control);
  background: none;
  color: var(--ds-text-label);
  font: inherit;
  cursor: pointer;
}

/* `.s-ghost:hover{background:#00000008;border-color:#00000012}` */
.shell-search__ghost:hover,
.shell-search:focus-within .shell-search__ghost {
  background: var(--ds-bg-hover);
  border-color: var(--ds-border-subtle);
  color: var(--ds-text-secondary);
}

.shell-search__icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}

/* `.klabel{font-size:9px;color:#9a9aa2;letter-spacing:.4px}` — the kbd chip
   loses its box and becomes a whisper. */
.shell-search__hint {
  font-size: 9px;
  letter-spacing: 0.4px;
  color: var(--ds-text-dim);
}

/* `.sfly{top:calc(100% + 6px);left:0;width:320px;border-radius:10px;padding:10px}` */
.shell-search__fly {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 100;
  display: none;
  width: 320px;
  padding: 10px;
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-elevated);
  box-shadow: var(--ds-shadow-popover);
  cursor: default;
  --shell-dot-ring: var(--ds-bg-elevated);
}

.shell-search:hover .shell-search__fly,
.shell-search:focus-within .shell-search__fly {
  display: block;
}

/* `.sfly input{font-size:12.5px;border:1px solid #d8d8de;border-radius:7px;
   padding:7px 10px;box-shadow:inset 0 1px 2px #00000010}` */
.shell-search__field {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--ds-border-control);
  border-radius: var(--ds-radius-group);
  background: var(--ds-bg-control);
  color: var(--ds-text-primary);
  font: inherit;
  font-size: 12.5px;
  outline: none;
}

.shell-search__field:focus {
  border-color: var(--ds-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ds-accent) 12%, transparent);
}

/* `.sfly .hint{display:flex;gap:10px;font-size:10px;padding:8px 2px 2px}` */
.shell-search__hints {
  display: flex;
  gap: 10px;
  padding: 8px 2px 2px;
  font-size: 10px;
  color: var(--ds-text-dim);
}

.shell-search__hints b {
  color: var(--ds-text-secondary);
  font-weight: 650;
}

.shell-search__recent {
  padding-top: 6px;
}

/* `.sfly .recent button{gap:8px;font-size:12px;padding:5px 7px;border-radius:6px}` */
.shell-search__recent-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 5px 7px;
  border: 0;
  border-radius: var(--ds-radius-control);
  background: none;
  color: var(--ds-text-secondary);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.shell-search__recent-row:hover {
  background: var(--ds-accent-wash);
  color: var(--ds-text-primary);
}

.shell-search__recent-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell-search__recent-detail {
  flex: 0 0 auto;
  font-family: var(--ds-font-mono);
  font-size: 10.5px;
  color: var(--ds-text-dim);
}

@media (pointer: coarse) {
  .shell-search__recent-row {
    min-height: 44px;
  }
}
</style>
