<script setup lang="ts">
// @experimental
// `MdLinkPopover` — the edit card that appears while the cursor sits inside
// a link (`anchors.link`): target and alias inputs, note search for wikilink
// targets, Open and Remove. A CodeMirror range has no anchor element, so
// this is `Teleport` + `useAnchoredPosition`, not a `UPopover`.
//
// Wikilinks edit `target` and `|alias`; for a markdown link the "alias"
// input edits the `[label]` text — the anchors carry only the URL target, so
// the label is read from the link's own syntax node (`mdMarkdownLinkLabel`).
// The anchors report a markdown target decoded (no `<…>`, no backslash
// escapes), and `setLinkAt` encodes an edited one. While the target input
// still holds what it was seeded with, Apply passes `keepTarget`, so a
// label-only edit leaves the destination exactly as written.
// Embeds (`![[x]]`) show Open ONLY: the engine's `setLinkAt` kind union has
// no embed and `removeLinkAt` derives its node from Link/Wikilink only, so
// neither input nor Remove is rendered for one.
//
// Edits go through `mdLinkEdit`: `setLinkAt`/`removeLinkAt` on the link the
// tree reports at the cursor AT DISPATCH TIME, not the anchors prop's range
// (an edit elsewhere may have moved it since). The alias is always passed
// explicitly — see `mdApplyLinkAtCursor`.
//
// The engine opens wikilinks, embeds and tags, never markdown links; its
// `directUrl` predicate is unexported, so Open labels every markdown link
// `'external'` — a relative note path reaches the host as external.
//
// Focus: the popover MAY take focus (users type in it) but only when the
// user clicks into it — nothing autofocuses on appearance, so a cursor
// merely passing through a link never yanks focus out of the editor.
//
// A read-only document is Open-only too, as an embed is: `mdLinkEdit` refuses
// to write one, so there are no inputs and no Remove to offer.
//
// The result list swallows `mousedown`, as the bubble and table menus do on
// their roots. WebKit does not focus a pressed button, so without it the
// target input's `focusout` arrives with no `relatedTarget`, closes the
// search, and the row is gone before its `click`.
//
// The search list's keyboard-selection idiom (active-key ref, unmodified
// Arrow keys move it, Enter chooses, mouseenter follows the pointer) is
// `DsCommandPalette.vue`'s, in `@osdlc/ui`.
import DsIconButton from '@osdlc/ui/app/components/DsIconButton.vue'
import DsInput from '@osdlc/ui/app/components/DsInput.vue'
import DsMenuRow from '@osdlc/ui/app/components/DsMenuRow.vue'
import { useAnchoredPosition } from '@osdlc/ui/app/composables/useAnchoredPosition'
import { surfaceClasses } from '@osdlc/ui/app/utils/dsSemantics'
import { isUnmodifiedKey } from '@osdlc/ui/app/utils/keys'
import type { EditorView } from '@codemirror/view'
import {
  resolveTarget,
  type EditorAnchors,
  type LinkResolution,
  type NoteSearchResult,
} from '@osdlc/markdown-editor'
import { isSafeLinkPath } from '@osdlc/markdown-render'
import { computed, ref, watch } from 'vue'
import { mdApplyLinkAtCursor, mdMarkdownLinkLabel, mdRemoveLinkAtCursor } from '../utils/mdLinkEdit'
import { mdLinkPopoverVisible } from '../utils/mdOverlays'
import type { MarkdownProvider } from '../utils/mdTypes'

const props = defineProps<{
  /** The surface's `useMarkdownAnchors` window. `null` (or no link) hides. */
  anchors: EditorAnchors | null
  /** The mounted editor view; edits dispatch against it. */
  view: EditorView | null
  /** Note search and link resolution. */
  provider: MarkdownProvider
  /** Path of the containing note, forwarded to the resolver. */
  notePath?: string
  /** The surface's `readonly`. Followed live, unlike the view's own facet. */
  readonly?: boolean
}>()

const emit = defineEmits<{
  /** Open action — the same shape `MdSurface` emits, which forwards it. */
  'open-link': [resolution: LinkResolution, newTab: boolean]
}>()

const SEARCH_DEBOUNCE_MS = 150
const MAX_RESULTS = 8

const link = computed(() => props.anchors?.link ?? null)
const visible = computed(
  () => mdLinkPopoverVisible(props.anchors) && props.anchors?.rects.link != null,
)
/**
 * Embeds and read-only documents are Open-only (see header). Both read-only
 * signals count: the prop is reactive, while the view's facet is fixed at
 * editor creation and is what `mdLinkEdit` checks before it writes.
 */
const editable = computed(
  () =>
    link.value != null &&
    link.value.kind !== 'embed' &&
    props.readonly !== true &&
    props.view?.state.readOnly !== true,
)

// ── Inputs, reseeded per link ────────────────────────────────────────────

const targetInput = ref('')
const aliasInput = ref('')
const root = ref<HTMLElement | null>(null)
/**
 * The target the input was last seeded with. While the input still reads it,
 * Apply keeps the destination as written (see header).
 */
let seededTarget: string | null = null
/** True while focus is inside the popover — typing must not be reseeded away. */
const focusWithin = ref(false)

/** A markdown link's `[label]`, read from the tree (see header). */
function markdownLabel(at: { from: number; to: number }): string {
  const state = props.view?.state
  return (state && mdMarkdownLinkLabel(state, at)) ?? ''
}

// ── Wikilink target search state ─────────────────────────────────────────
// Declared BEFORE the immediate `watch(linkKey)` below: its callback calls
// `closeSearch`, and a hoisted function reading a `let`/`const` that has not
// yet initialised throws in the temporal dead zone — during SSR setup too.

const results = ref<NoteSearchResult[]>([])
const searchOpen = ref(false)
const activePath = ref<string | null>(null)
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchToken = 0

function closeSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = null
  searchToken++
  searchOpen.value = false
  results.value = []
  activePath.value = null
}

// Every anchors emission (a scroll included) carries a fresh `link` object;
// keying on its fields keeps this from firing — and wiping open search
// results — unless the link itself changed.
const linkKey = computed(() => {
  const current = link.value
  if (!current) return null
  return [current.kind, current.from, current.to, current.target, current.alias ?? ''].join('\0')
})

watch(
  linkKey,
  () => {
    closeSearch()
    const next = link.value
    if (!next) return
    // Every editor dispatch re-emits anchors; while the user is typing in
    // here, the document's link is what their LAST apply wrote, so reseeding
    // would wipe the keystrokes since. Reseed only from outside the popover.
    if (focusWithin.value) return
    targetInput.value = next.target
    seededTarget = next.target
    aliasInput.value = next.kind === 'markdown' ? markdownLabel(next) : (next.alias ?? '')
  },
  { immediate: true },
)

function onFocusout(event: FocusEvent): void {
  focusWithin.value = root.value?.contains(event.relatedTarget as Node | null) === true
  if (!focusWithin.value) closeSearch()
}

// Hiding removes the `v-if` root. WebKit and Firefox fire no `focusout` when
// a focused element leaves the DOM, so the flag would stay stuck and the next
// link's reseed above would be skipped. Reset here instead.
watch(visible, (shown) => {
  if (shown) return
  focusWithin.value = false
  closeSearch()
})

// ── Wikilink target search ───────────────────────────────────────────────

/** User keystroke in the target input — wikilinks search the index. */
function onTargetInput(): void {
  if (link.value?.kind === 'markdown') return
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void search(targetInput.value.trim()), SEARCH_DEBOUNCE_MS)
}

async function search(query: string): Promise<void> {
  if (!query) {
    closeSearch()
    return
  }
  const mine = ++searchToken
  const found = (await props.provider.searchNotes(query)).slice(0, MAX_RESULTS)
  if (mine !== searchToken) return
  results.value = found
  searchOpen.value = found.length > 0
  if (!found.some((note) => note.path === activePath.value)) {
    activePath.value = found[0]?.path ?? null
  }
}

function move(step: number): void {
  const paths = results.value.map((note) => note.path)
  if (paths.length === 0) return
  const index = paths.indexOf(activePath.value ?? '')
  activePath.value = paths[(index + step + paths.length) % paths.length] ?? null
}

/** Picking a result inserts its TITLE as the wikilink target and applies. */
function choose(note: NoteSearchResult): void {
  targetInput.value = note.title
  closeSearch()
  apply()
}

function onTargetKeydown(event: KeyboardEvent): void {
  if (searchOpen.value && event.key === 'ArrowDown' && isUnmodifiedKey(event)) {
    event.preventDefault()
    move(1)
  } else if (searchOpen.value && event.key === 'ArrowUp' && isUnmodifiedKey(event)) {
    event.preventDefault()
    move(-1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const active = results.value.find((note) => note.path === activePath.value)
    if (searchOpen.value && active) choose(active)
    else apply()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    if (searchOpen.value) closeSearch()
    else props.view?.focus()
  }
}

function onAliasKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault()
    apply()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    props.view?.focus()
  }
}

// ── Actions ──────────────────────────────────────────────────────────────

/** Rewrite the link; a blank target is refused, and focus returns to the target input. */
function apply(): void {
  if (!props.view || !editable.value) return
  const applied = mdApplyLinkAtCursor(props.view, {
    target: targetInput.value,
    alias: aliasInput.value,
    keepTarget: seededTarget !== null && targetInput.value === seededTarget,
  })
  if (applied) seededTarget = targetInput.value
  else root.value?.querySelector('input')?.focus()
}

/** Unlink: the link's range becomes its display text. */
function remove(): void {
  if (!props.view || !editable.value) return
  if (mdRemoveLinkAtCursor(props.view)) props.view.focus()
}

/**
 * Emit `open-link`. A wikilink or embed target goes through `resolveTarget`,
 * as the editor's click path does; a markdown link is always `'external'`
 * (see header).
 */
function open(event: MouseEvent): void {
  const current = link.value
  if (!current) return
  const target = current.target
  const resolution: LinkResolution =
    current.kind === 'markdown'
      ? {
          kind: 'external',
          path: target,
          display: markdownLabel(current) || target,
        }
      : resolveTarget({ provider: props.provider, notePath: props.notePath }, current.target)
  if (resolution.path !== undefined && !isSafeLinkPath(resolution.path)) return
  emit('open-link', resolution, event.metaKey || event.ctrlKey)
}

// ── Position ─────────────────────────────────────────────────────────────

const { position } = useAnchoredPosition({
  el: root,
  anchor: () => props.anchors?.rects.link ?? null,
  open: () => visible.value,
  deps: () => [results.value.length, link.value?.kind],
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      ref="root"
      role="dialog"
      aria-label="Edit link"
      data-testid="md-link-popover"
      class="fixed z-50 flex w-72 flex-col gap-1.5 p-2"
      :class="surfaceClasses('overlay')"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      @focusout="onFocusout"
      @focusin="focusWithin = true"
    >
      <div class="flex items-center gap-1">
        <DsInput
          v-if="editable"
          v-model="targetInput"
          size="xs"
          class="min-w-0 flex-1"
          :placeholder="link?.kind === 'markdown' ? 'URL' : 'Note'"
          data-testid="md-link-popover-target"
          @input="onTargetInput"
          @keydown="onTargetKeydown"
        />
        <span
          v-else
          class="min-w-0 flex-1 truncate px-1 text-xs text-(--ds-text-secondary)"
          data-testid="md-link-popover-embed-target"
        >
          {{ link?.target }}
        </span>
        <DsIconButton
          icon="i-lucide-external-link"
          ariaLabel="Open link"
          intent="ghost"
          size="xs"
          data-testid="md-link-popover-open"
          :disabled="link?.kind === 'markdown' && !isSafeLinkPath(link.target)"
          @click="open"
        />
        <DsIconButton
          v-if="editable"
          icon="i-lucide-unlink"
          ariaLabel="Remove link"
          intent="ghost"
          size="xs"
          data-testid="md-link-popover-remove"
          @click="remove"
        />
      </div>
      <DsInput
        v-if="editable"
        v-model="aliasInput"
        size="xs"
        :placeholder="link?.kind === 'markdown' ? 'Label' : 'Alias'"
        data-testid="md-link-popover-alias"
        @keydown="onAliasKeydown"
      />
      <div
        v-if="searchOpen"
        class="flex flex-col"
        data-testid="md-link-popover-results"
        @mousedown.prevent
      >
        <DsMenuRow
          v-for="note in results"
          :key="note.path"
          size="xs"
          :selected="note.path === activePath"
          data-testid="md-link-popover-result"
          @click="choose(note)"
          @mouseenter="activePath = note.path"
        >
          {{ note.title }}
          <template #trailing>
            <span class="max-w-32 truncate text-[10px] text-(--ds-text-muted)">
              {{ note.path }}
            </span>
          </template>
        </DsMenuRow>
      </div>
    </div>
  </Teleport>
</template>
