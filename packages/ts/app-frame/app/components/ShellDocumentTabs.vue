<script setup lang="ts">
// @experimental
/**
 * The document-tab row — `m6-subfunctions.html`'s `.etabs` carrying open files.
 *
 * ITS OWN ROW, above the sub-function strip, so one experience can show
 * both. (The mock shares one element only because Browse has no
 * sub-functions.) Each row renders only when it has something.
 *
 * Chrome only. A tab click activates a document (which re-points the selection,
 * see `useDocumentTabs`); what the stage renders for the active one is the
 * host's business.
 *
 * That extends to the glyph and the dot. A tab may carry its own `icon` and
 * `hue`, and this file draws them without asking what they mean — five open
 * documents that are five different things read as five different things
 * instead of five identical labels. Neither string is interpreted here, and a
 * tab that names neither falls back to the file glyph and the scope item's own
 * hue.
 *
 * The one verb it does carry is "Open in…", because a tab is the one place the
 * frame already holds the `{scopeItem, path}` pair that verb takes. It is
 * still not the frame doing the opening: `useOpenIn` is a host-registered
 * capability, and a host that registers none draws no button.
 *
 * # One strip per stage
 *
 * `stage` says which stage of the split layout this strip draws, and it draws
 * only that stage's tabs. Every strip is also a DROP TARGET: native HTML5
 * drag-and-drop, so dragging a tab from one strip into another moves the
 * document across, and dragging it within its own strip reorders it. Both are
 * one call — `moveToStage` — because both are the same gesture landing in a
 * different place. A drop that RESHAPES the layout is the stage body's, not
 * the strip's (`StageColumn.vue`).
 *
 * A page that claims `hideDocumentTabs` (`claimShellChromeOverride`) hides
 * the row while it is mounted; the tabs stay open for the next page.
 *
 * Pointer-only: a keyboard route to another stage would be a command, not a
 * drag, and no such command exists.
 */
import { ref } from 'vue'
import {
  activateDocument,
  beginTabDrag,
  closeDocument,
  droppedDocumentKey,
  endTabDrag,
  moveToStage,
  useDocumentTabs,
  useTabDrag,
  DOCUMENT_TAB_MIME,
  type DocumentTab,
} from '../composables/useDocumentTabs'
import { ROOT_STAGE, type StageId } from '../utils/stageTree'
import { useActiveScope } from '../composables/useActiveScope'
import { useShellChromeOverride } from '../composables/useShellChromeOverride'
import { listOpenIn, openIn, useOpenInAvailable, type OpenInApp } from '../composables/useOpenIn'
import { scopeHueStyle, scopeItemHueStyle } from '../utils/scopeItems'

/** A document is a file until told otherwise. */
const FALLBACK_GLYPH = 'i-lucide-file-text'

const props = withDefaults(defineProps<{ stage?: StageId }>(), { stage: ROOT_STAGE })

// Read once: which stage a strip draws is settled by whoever mounted it.
const { tabs, activeKey } = useDocumentTabs(props.stage)
const scope = useActiveScope()
const canOpen = useOpenInAvailable()
const dragging = useTabDrag()
const chromeOverride = useShellChromeOverride()

// One menu's worth of state, not one per tab: only one popover is ever open,
// and a row of N tabs must cost zero probes until someone opens one. The list
// is re-read on every expand — an app installed since the last look should
// show up, and a single local probe is not worth a cache the host cannot
// invalidate.

/** The key of the tab whose menu is open, or none. */
const openInFor = ref<string | null>(null)
const apps = ref<OpenInApp[]>([])
const loading = ref(false)
/**
 * Bumped by every expand and collapse. A key comparison is not enough: closing
 * and reopening the SAME tab's menu leaves `openInFor` where it was, and the
 * first probe would then pass as the current one.
 */
let probe = 0

async function expand(tab: DocumentTab, isOpen: boolean): Promise<void> {
  const mine = ++probe
  openInFor.value = isOpen ? tab.key : null
  if (!isOpen) return
  apps.value = []
  loading.value = true
  try {
    const result = await listOpenIn(tab.scopeItem, tab.path)
    // A later expand/collapse may have happened before this settles; only
    // the latest open's fetch may write the shared state.
    if (mine === probe) apps.value = result
  } finally {
    if (mine === probe) loading.value = false
  }
}

async function open(tab: DocumentTab, appId: string): Promise<void> {
  openInFor.value = null
  const failure = await openIn(tab.scopeItem, tab.path, appId)
  // Resolved in the handler rather than at setup, matching the frame's own
  // `useNotifications.ts`. `show` and not the `error` shorthand: the frame
  // declares only `show` (types/design-system.d.ts), because that is the whole
  // of the toast surface it depends on.
  if (failure !== null)
    useDsToast().show({ status: 'error', title: 'Could not open', description: failure })
}

/**
 * The dot's hue. A tab that names its own wins; otherwise it comes from the
 * host's own scope roster — the mock's per-vault tab dot. Nothing here knows
 * what a scope item or a hue is; it asks the registered provider, and an item
 * that is not in scope simply has no hue.
 */
function hueStyle(tab: DocumentTab) {
  if (tab.hue !== undefined) return scopeHueStyle(tab.hue)
  const item = scope.value.find((entry) => entry.id === tab.scopeItem)
  return item ? scopeItemHueStyle(item) : undefined
}

function ownerLabel(tab: DocumentTab): string {
  return scope.value.find((entry) => entry.id === tab.scopeItem)?.label ?? tab.scopeItem
}

function startDrag(event: DragEvent, tab: DocumentTab): void {
  beginTabDrag(tab.key)
  const data = event.dataTransfer
  if (data === null) return
  data.effectAllowed = 'move'
  data.setData(DOCUMENT_TAB_MIME, tab.key)
  // `text/plain` as well. Some engines refuse to start a drag that carries
  // only a private type, and a tab key is harmless as text.
  data.setData('text/plain', tab.key)
}

/** Land a dragged document in THIS strip's stage, before `at` or at the end. */
function drop(event: DragEvent, at?: string): void {
  const key = droppedDocumentKey(event)
  endTabDrag()
  if (key === null) return
  moveToStage(key, props.stage, at)
}
</script>

<template>
  <!-- Rendered while a drag is in flight even with nothing in it: the routed
       stage, whose last tab was dragged out, still has to be somewhere to drag
       one back to. -->
  <nav
    v-if="!chromeOverride.hideDocumentTabs && (tabs.length || dragging !== null)"
    class="shell-docs"
    data-shell-doc-tabs
    :data-shell-doc-count="tabs.length"
    :data-shell-doc-stage="stage"
    aria-label="Open documents"
    @dragover.prevent
    @drop.prevent="drop($event)"
  >
    <div
      v-for="tab in tabs"
      :key="tab.key"
      class="shell-docs__tab"
      :class="{
        'shell-docs__tab--on': tab.key === activeKey,
        'shell-docs__tab--dragging': tab.key === dragging,
      }"
      :style="hueStyle(tab)"
      :data-shell-doc-tab="tab.key"
      :data-shell-doc-scope="tab.scopeItem"
      :data-shell-doc-path="tab.path"
      :data-shell-doc-icon="tab.icon"
      :data-shell-doc-view="tab.view"
      :data-shell-doc-active="tab.key === activeKey ? 'true' : 'false'"
      :title="`${ownerLabel(tab)} · ${tab.path}`"
      draggable="true"
      @dragstart="startDrag($event, tab)"
      @dragend="endTabDrag()"
      @dragover.prevent
      @drop.prevent.stop="drop($event, tab.key)"
    >
      <button
        type="button"
        class="shell-docs__open"
        :aria-pressed="tab.key === activeKey"
        @click="activateDocument(tab.key)"
      >
        <span class="shell-docs__dot" />
        <UIcon :name="tab.icon ?? FALLBACK_GLYPH" class="shell-docs__glyph" />
        <span class="shell-docs__label">{{ tab.label }}</span>
      </button>
      <!-- Hidden until the tab is hovered or the button itself is focused —
           never `display:none`, so Tab still reaches it in tab order. -->
      <UPopover
        v-if="canOpen"
        :open="openInFor === tab.key"
        :content="{ align: 'start' }"
        @update:open="(v: boolean) => expand(tab, v)"
      >
        <button
          type="button"
          class="shell-docs__openin"
          data-shell-doc-open-in
          :aria-label="`Open ${tab.label} in…`"
          @click.stop
        >
          <UIcon name="i-lucide-external-link" class="shell-docs__glyph" />
        </button>
        <template #content>
          <ShellOpenInMenu
            :apps="apps"
            :loading="loading"
            @open="(appId: string) => open(tab, appId)"
          />
        </template>
      </UPopover>
      <button
        type="button"
        class="shell-docs__close"
        data-shell-doc-close
        :aria-label="`Close ${tab.label}`"
        @click="closeDocument(tab.key)"
      >
        ✕
      </button>
    </div>
  </nav>
</template>

<style scoped>
/* `.etabs{display:flex;align-items:flex-end;gap:2px;padding:8px 16px 0;
   flex:0 0 auto;overflow-x:auto;scrollbar-width:none}` */
.shell-docs {
  display: flex;
  flex: 0 0 auto;
  align-items: flex-end;
  gap: 2px;
  padding: 8px 16px 0;
  overflow-x: auto;
  scrollbar-width: none;
  background: var(--ds-bg-base);
}

.shell-docs::-webkit-scrollbar {
  display: none;
}

/* `.etabs button{gap:7px;padding:7px 13px;font-size:12.5px}` — the same tab
   silhouette the sub-function strip uses, so the two rows read as one system. */
.shell-docs__tab {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: var(--ds-radius-surface) var(--ds-radius-surface) 0 0;
  padding: 3px 8px 3px 11px;
  color: var(--ds-text-secondary);
}

.shell-docs__tab:hover {
  color: var(--ds-text-primary);
  background: var(--ds-bg-hover);
}

/* `.etabs button.on{background:#fff;border-color:#e3e3e8;font-weight:650}` */
.shell-docs__tab--on {
  background: var(--ds-bg-surface);
  border-color: var(--ds-border);
  color: var(--ds-text-primary);
  font-weight: 650;
}

.shell-docs__open {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  border: 0;
  padding: 4px 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

/* The mock's per-vault tab dot, in the scope item's own hue. */
.shell-docs__dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-vault-color);
  box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--ds-text-primary) 15%, transparent);
}

.shell-docs__glyph {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
}

.shell-docs__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
}

/* Hidden until the tab is hovered or this button gets focus — unlike the
   always-visible close glyph, since closing a tab is the commoner verb and
   this one can stay out of the way until asked for. */
.shell-docs__openin {
  display: inline-flex;
  flex: 0 0 auto;
  border: 0;
  border-radius: var(--ds-radius-xs);
  padding: 1px 3px;
  background: transparent;
  color: var(--ds-text-dim);
  line-height: 1;
  cursor: pointer;
  opacity: 0;
}
.shell-docs__tab:hover .shell-docs__openin,
.shell-docs__openin:focus-visible {
  opacity: 1;
}
.shell-docs__openin:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

/* `.etabs button .x{color:#b0b0b8;font-size:10px;padding:1px 3px;border-radius:4px}` */
.shell-docs__close {
  flex: 0 0 auto;
  border: 0;
  border-radius: var(--ds-radius-xs);
  padding: 1px 3px;
  background: transparent;
  color: var(--ds-text-dim);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
}
.shell-docs__close:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

@media (pointer: coarse) {
  .shell-docs__tab {
    padding-block: 0;
  }
  .shell-docs__open {
    min-height: 44px;
  }
  .shell-docs__openin,
  .shell-docs__close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 32px;
    min-height: 44px;
    opacity: 1;
  }
}

:focus-visible {
  outline: var(--ds-focus-ring-width) solid var(--ds-focus-ring-color);
  outline-offset: 1px;
}
</style>
