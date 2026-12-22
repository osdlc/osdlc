<script setup lang="ts">
// @experimental
// `MdHoverPreview` — the wikilink hover preview card. Bodies load through the
// layer's `MarkdownProvider`; placement is `useAnchoredPosition`.
//
// Three details carry the whole feel of this thing:
//
// - **The 300ms delay.** A preview that fires on `mouseenter` fires while the
//   pointer is crossing the link on its way somewhere else, which reads as the
//   page flickering at you. 300ms is long enough to mean "I stopped here".
// - **It renders the slice, not the note.** `[[Note#Heading]]` previews the
//   heading's section and `[[Note#^block]]` previews the block, using the same
//   `sliceEmbed` the renderer's own transclusion uses — so a hover and an
//   embed of the same target always agree.
// - **The pointer can't reach it — the keyboard still can.** `pointer-events:
//   none` keeps the card from stealing the hover that is keeping it open, but
//   it does nothing about tab order. That is why the renderer's block chrome is
//   turned off below — the code fence's copy and wrap buttons, and a table's
//   sort headers and CSV copy button. A `role="tooltip"` dead to the mouse
//   should not hand a keyboard user a row of live controls it cannot show
//   being pressed. `{ pre: undefined, table: undefined }` is the documented
//   opt-out — `matchOverride` skips a falsy entry and renders the bare element.
//   It covers only that chrome; a callout's fold toggle, a task checkbox, and
//   wikilinks still render as focusable nodes here.
//
// A provider without `loadNote` has nothing to preview: the component renders
// nothing and never even arms the hover timer.
import { defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { sliceEmbed, type MarkdownRenderOptions } from '@osdlc/markdown-render'
import type { ComponentMap, WikilinkTarget } from '@osdlc/markdown-render-vue'
import { useAnchoredPosition } from '@osdlc/ui/app/composables/useAnchoredPosition'
import type { MarkdownProvider } from '../utils/mdTypes'

// Async: this card is mounted in every surface mode but renders only on
// hover, and a static import would put the renderer's Vue layer into every
// chunk that mounts the surface.
const MdViewer = defineAsyncComponent(() => import('./MdViewer.vue'))

const props = defineProps<{
  /** The host's provider. The preview loads bodies through `provider.loadNote`. */
  provider: MarkdownProvider
  /** The hovered wikilink — the renderer's `link-hover` payload. `null` hides. */
  target: { resolution: WikilinkTarget; el: HTMLElement } | null
  /** Pipeline options for the previewed body, forwarded to `MdViewer`. */
  renderOptions?: MarkdownRenderOptions
}>()

/** How long a pointer must rest on a link before the card appears. */
const HOVER_DELAY_MS = 300

/** Cap the card so a long note previews its opening rather than filling the screen. */
const MAX_HEIGHT_PX = 320
const CARD_WIDTH_PX = 380

/**
 * No block chrome in here — see the header. Declared once per instance,
 * outside the render function, because a `components` object rebuilt per
 * render is a new prop identity every render, which re-walks the tree for
 * nothing.
 */
const PREVIEW_COMPONENTS: ComponentMap = { pre: undefined, table: undefined }

const visible = ref(false)
/** The previewed note's provider path — the spelling the nested viewer needs. */
const notePath = ref<string | null>(null)
const noteTitle = ref('')
const body = ref<string | null>(null)
const card = ref<HTMLElement | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null
let token = 0
/** The link element the visible card was loaded for — see the target watcher. */
let shownFor: HTMLElement | null = null

const { position, maxHeight } = useAnchoredPosition({
  el: card,
  anchor: () => props.target?.el.getBoundingClientRect() ?? null,
  open: () => visible.value,
  deps: () => body.value,
})

watch(
  () => props.target,
  (target) => {
    if (timer) clearTimeout(timer)
    if (
      !props.provider.loadNote ||
      !target ||
      target.resolution.kind !== 'note' ||
      !target.resolution.path
    ) {
      visible.value = false
      return
    }
    // A different link than the one the visible card was loaded for: hide
    // first. The anchor is read live from `props.target`, so a card left
    // visible through the delay would jump — still carrying the old link's
    // content — to the new link's position.
    if (visible.value && target.el !== shownFor) visible.value = false
    timer = setTimeout(() => void show(target), HOVER_DELAY_MS)
  },
)

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  token++
})

async function show(target: { resolution: WikilinkTarget; el: HTMLElement }) {
  const load = props.provider.loadNote
  const path = target.resolution.path
  if (!load || !path) return
  const mine = ++token
  const note = await load(path)
  // The pointer may have moved on while the read was in flight.
  if (mine !== token || !note || props.target?.el !== target.el) return

  const slice = sliceEmbed(note.body, {
    heading: target.resolution.heading,
    blockId: target.resolution.blockId,
  })
  notePath.value = path
  noteTitle.value = stem(path) || target.resolution.display
  body.value = slice ?? note.body
  shownFor = target.el
  visible.value = true
}

/** A note's display name: the path's last segment, `.md` stripped. */
function stem(path: string): string {
  const last = path.split('/').pop() ?? path
  return last.replace(/\.md$/i, '')
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && body !== null"
      ref="card"
      class="pointer-events-none fixed z-50 overflow-hidden rounded-(--ds-radius-md) border border-(--ds-border) bg-(--ds-bg-elevated) shadow-(--ds-shadow-popover)"
      :style="{
        top: `${position.top}px`,
        left: `${position.left}px`,
        width: `${CARD_WIDTH_PX}px`,
        maxHeight: `min(${MAX_HEIGHT_PX}px, ${maxHeight})`,
      }"
      role="tooltip"
      data-testid="md-hover-preview"
    >
      <p
        class="m-0 truncate border-b border-(--ds-border-subtle) px-3 py-1.5 text-[11px] font-medium text-(--ds-text-secondary)"
        data-testid="md-hover-preview-title"
      >
        {{ noteTitle }}
      </p>
      <div
        class="overflow-hidden px-3 py-2 text-xs"
        :style="{ maxHeight: `${MAX_HEIGHT_PX - 32}px` }"
        data-testid="md-hover-preview-body"
      >
        <MdViewer
          :body="body"
          :note-path="notePath ?? undefined"
          :render-options="renderOptions"
          :components="PREVIEW_COMPONENTS"
        />
      </div>
    </div>
  </Teleport>
</template>
