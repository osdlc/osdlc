<script setup lang="ts">
// @experimental
// `DsDisclosure` — a collapsed section for content that is not the page's
// main content. Collapsed, it is one row: a chevron, a label, and either the
// content's first-line summary or a muted empty hint. Expanded, the default slot renders the caller's own
// content (an editor, say) — this component owns only the disclosure, never
// that content.
//
// The optional `actions` slot sits beside the row, outside the toggle
// button — an action a reader reaches for more often than the body itself
// (a Copy) stays one click away while collapsed, and nesting it inside the
// button would be both invalid markup and an unreachable control.
//
// Open/closed persists in `localStorage` keyed by `persistKey`, so each
// consumer's own item keeps its own remembered state rather than every
// disclosure on a page sharing one flag. Omitting `persistKey` makes the
// open state ordinary component-local state (starts at `defaultOpen`,
// forgotten on unmount) — for a caller that doesn't need it remembered.
//
// Consumes: `--ds-*` tokens, `UIcon` (Nuxt UI).
import { computed, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    /** Section title. With no content the row reads `Add <title>`, lowercased. */
    title?: string
    /** One-line preview of the content, shown in the row when non-empty, open or collapsed. */
    summary?: string
    /** Shown in the row in place of `summary` when there is no content yet. */
    emptyHint?: string
    /** localStorage key suffix that remembers this disclosure's open state. Omit for unpersisted, component-local state. */
    persistKey?: string
    /** Initial open state before any persisted value is read. */
    defaultOpen?: boolean
  }>(),
  {
    title: 'Details',
    summary: '',
    emptyHint: 'Nothing here yet.',
    persistKey: undefined,
    defaultOpen: false,
  },
)

const STORAGE_PREFIX = 'osdlc.ds-disclosure.'

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function readPersistedOpen(key: string): boolean | null {
  const s = storage()
  if (!s) return null
  try {
    const raw = s.getItem(STORAGE_PREFIX + key)
    return raw === null ? null : raw === '1'
  } catch {
    return null
  }
}

function writePersistedOpen(key: string, value: boolean) {
  const s = storage()
  if (!s) return
  try {
    s.setItem(STORAGE_PREFIX + key, value ? '1' : '0')
  } catch {
    // Quota exceeded / storage disabled — drop the write silently.
  }
}

function initialOpen(key: string | undefined): boolean {
  return (key ? readPersistedOpen(key) : null) ?? props.defaultOpen
}

const open = ref(initialOpen(props.persistKey))

// A caller can swap items under a mounted disclosure, so the open state
// follows the key. Only a toggle writes, so reading a key never stores it.
watch(
  () => props.persistKey,
  (key) => {
    open.value = initialOpen(key)
  },
)

const isEmpty = computed(() => props.summary.trim().length === 0)
const rowLabel = computed(() => (isEmpty.value ? `Add ${props.title.toLowerCase()}` : props.title))
const rowHint = computed(() => (isEmpty.value ? props.emptyHint : props.summary))

// Written here rather than from a watch on `open`, so re-reading a new key
// never saves that key's starting state under it.
function toggle() {
  open.value = !open.value
  if (props.persistKey) writePersistedOpen(props.persistKey, open.value)
}
</script>

<template>
  <section class="ds-disclosure">
    <div class="ds-disclosure__head">
      <button
        type="button"
        class="ds-disclosure__row pointer-coarse:min-h-11"
        :aria-expanded="open"
        @click="toggle"
      >
        <UIcon
          :name="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
          class="size-3.5 shrink-0 text-(--ds-text-secondary)"
        />
        <span class="ds-disclosure__label">{{ rowLabel }}</span>
        <span class="ds-disclosure__hint">{{ rowHint }}</span>
      </button>
      <div v-if="$slots.actions" class="ds-disclosure__actions">
        <slot name="actions" />
      </div>
    </div>

    <div v-if="open" class="ds-disclosure__body">
      <div class="ds-disclosure__editor">
        <slot />
      </div>
      <div v-if="$slots.footer" class="ds-disclosure__footer">
        <slot name="footer" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.ds-disclosure {
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-bg-surface);
}

.ds-disclosure__head {
  display: flex;
  align-items: center;
}

/* The left padding keeps a small action 24px clear of the row's button (WCAG 2.5.8). */
.ds-disclosure__actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  padding-right: 12px;
  padding-left: 4px;
}

.ds-disclosure__row {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
}

.ds-disclosure__row:hover {
  background: var(--ds-bg-hover);
}

.ds-disclosure__label {
  flex-shrink: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--ds-text-primary);
}

.ds-disclosure__hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--ds-text-muted);
}

.ds-disclosure__body {
  border-top: 1px solid var(--ds-border);
}

.ds-disclosure__editor {
  padding: 4px;
}

.ds-disclosure__footer {
  border-top: 1px solid var(--ds-border);
  padding: 6px 12px;
}
</style>
