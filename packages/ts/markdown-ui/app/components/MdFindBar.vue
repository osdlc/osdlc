<script setup lang="ts">
// @experimental
// `MdFindBar` — the in-document find bar, one bar for all three modes.
//
// The `DsInput` owns its box and focus ring, so the bar draws no
// `focus-within` ring of its own.
//
// Chrome only. Every decision about what a query means, which match is active
// and what gets painted belongs to `useMarkdownFind`, which the host owns;
// this component renders that state and reports keystrokes and clicks. The
// same bar over reading, live and source is the point of the split — one
// place to get the count, the wrap and the announcement right.
//
// ## Why Enter is handled here and not by a host dispatcher
//
// Chord dispatchers (the notes shell's, and CodeMirror's own keymap) refuse
// to fire inside an INPUT, which is what keeps a bare letter chord from being
// a menace while someone is typing. The same rule means Enter and Shift+Enter
// cannot reach this bar as commands, so the input handles them itself.
//
// Escape is deliberately NOT here. Focus can be on any of the three buttons,
// or back in the prose, or in CodeMirror, and Escape has to end find from all
// of them; a handler on this input would only work while the box itself is
// focused. `useMarkdownFind` owns it, on the container, for exactly as long
// as the bar is open.
//
// ## The bar takes no space in the document flow
//
// It is a pinned overlay: a zero-height sticky wrapper with the bar
// absolutely positioned inside it. Giving it real height would move the
// reading content on open, and a host's `ResizeObserver`-based scroll memory
// reads that as the document's height settling — which reopens a
// scroll-restore window over a reader who was simply searching.
import { computed, onMounted, ref, watch } from 'vue'

/**
 * Which modifier this platform calls "mod".
 *
 * Read from the user agent because agreeing with CodeMirror is what matters
 * here: this branch exists to catch the repeat of a chord CodeMirror let
 * through, and CodeMirror tests the real platform.
 */
function isMacLike(): boolean {
  if (typeof navigator === 'undefined') return true
  return /Mac/.test(navigator.platform) || /iPhone|iPad|iPod/.test(navigator.userAgent)
}

const props = defineProps<{
  /** Matches for the applied query. */
  total: number
  /** Zero-based index of the active match, or `-1`. */
  index: number
  /** The count stopped at its cap, so the real total is higher. */
  capped: boolean
  /** The query the counts describe. Empty means nothing has been searched. */
  applied: string
  /** The counts are mid-handover between engines, so they mean nothing yet. */
  pending: boolean
  /** Heading sections and list items folded away, and therefore not rendered. */
  foldedCount: number
  /** Changes whenever the bar should take focus — a repeated mod+f included. */
  focusTick: number
}>()

const emit = defineEmits<{
  next: []
  previous: []
  close: []
}>()

const query = defineModel<string>('query', { required: true })

// `DsInput` wraps `UInput` and exposes no input ref of its own, so the native
// element is reached through the bar's root.
const bar = ref<HTMLElement | null>(null)

function focusInput(): void {
  const el = bar.value?.querySelector('input')
  if (!el) return
  el.focus()
  // Selected rather than appended to: a second mod+f means "search for
  // something else", and the reader should be able to just type it.
  el.select()
}

onMounted(focusInput)
watch(() => props.focusTick, focusInput)

/**
 * The count has nothing to report — either nothing has been searched, or the
 * engines are mid-handover across a mode switch and the numbers on hand
 * describe a surface that is no longer on screen. Saying nothing for a frame
 * beats saying `No results` about a document with five matches in it.
 */
const idle = computed(() => props.applied === '' || props.pending)

/** `12`, or `2000+` once counting stopped at the cap. */
const totalLabel = computed(() => `${props.total}${props.capped ? '+' : ''}`)

/** What the bar shows: `3/12`, `No results`, or nothing at all. */
const countLabel = computed(() => {
  if (idle.value) return ''
  if (props.total === 0) return 'No results'
  return `${props.index + 1}/${totalLabel.value}`
})

/**
 * The same fact, said out loud. `3/12` is a glyph a screen reader renders as
 * "three slash twelve"; the live region gets the sentence instead.
 */
const announcement = computed(() => {
  if (idle.value) return ''
  if (props.total === 0) return 'No results'
  const of = props.capped ? `more than ${props.total}` : `${props.total}`
  return `${props.index + 1} of ${of}`
})

const foldedNote = computed(() => {
  const count = props.foldedCount
  if (count === 0) return ''
  return `${count} folded section${count === 1 ? '' : 's'} not searched`
})

function onKeydown(event: KeyboardEvent): void {
  // Nothing while the IME still holds the keystroke — the Enter that accepts a
  // candidate is not the Enter that steps to the next match.
  if (isImeKeydown(event)) return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (event.shiftKey) emit('previous')
    else emit('next')
    return
  }
  // The chord that opened this bar, pressed again while the box has focus.
  // Neither a host dispatcher nor CodeMirror can see it here, so without this
  // the browser's own find bar opens over ours.
  //
  // Narrow, because neighbours often share the letter: `mod+shift+f` is
  // commonly a whole-vault search, and on macOS a bare `ctrl+f` is the
  // system's move-cursor-right. Only the platform's own modifier, alone,
  // means "find in this document again".
  const platformMod = isMacLike()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
  if (event.key.toLowerCase() === 'f' && platformMod && !event.shiftKey && !event.altKey) {
    event.preventDefault()
    focusInput()
  }
}
</script>

<template>
  <div class="sticky top-0 z-30 h-0 min-h-0 flex-none overflow-visible">
    <div
      ref="bar"
      class="absolute top-2 right-5 flex max-w-[calc(100%-40px)] flex-col gap-0.5 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-elevated) p-1.5 shadow-(--ds-shadow-popover)"
      role="search"
      aria-label="Find in this document"
      data-testid="md-find-bar"
    >
      <div class="flex items-center gap-1.5">
        <DsInput
          v-model="query"
          type="text"
          icon="i-lucide-search"
          class="w-[18ch]"
          placeholder="Find…"
          aria-label="Find in this document"
          autocomplete="off"
          spellcheck="false"
          data-testid="md-find-input"
          @keydown="onKeydown"
        />

        <!-- Persistent, and empty until it has something to say: a live region
             inserted along with its text is announced unreliably. Fixed width
             so stepping does not shuffle the buttons as the digits change. -->
        <div
          class="min-w-[7ch] flex-none text-right text-[11px] whitespace-nowrap text-(--ds-text-muted) tabular-nums"
          role="status"
          aria-live="polite"
          data-testid="md-find-count"
        >
          <span aria-hidden="true" data-testid="md-find-count-label">{{ countLabel }}</span>
          <span class="sr-only">{{ announcement }}</span>
        </div>

        <DsIconButton
          icon="i-lucide-chevron-up"
          ariaLabel="Previous match"
          size="xs"
          :disabled="total === 0"
          data-testid="md-find-previous"
          @click="emit('previous')"
        />
        <DsIconButton
          icon="i-lucide-chevron-down"
          ariaLabel="Next match"
          size="xs"
          :disabled="total === 0"
          data-testid="md-find-next"
          @click="emit('next')"
        />
        <DsIconButton
          icon="i-lucide-x"
          ariaLabel="Close find"
          size="xs"
          data-testid="md-find-close"
          @click="emit('close')"
        />
      </div>

      <!-- Quiet and non-interactive. Folded text is not in the DOM at all (see
           `useMarkdownFind`), so saying nothing would leave the count silently
           short of what the reader believes the document contains. -->
      <p
        v-if="foldedNote"
        class="m-0 px-0.5 text-[10px] text-(--ds-text-muted)"
        data-testid="md-find-folded"
      >
        {{ foldedNote }}
      </p>
    </div>
  </div>
</template>
