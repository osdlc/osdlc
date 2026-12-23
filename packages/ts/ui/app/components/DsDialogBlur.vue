<script lang="ts">
/**
 * Why the dialog closed, in the order the surface can tell them apart. `back` is Android's back
 * button or gesture.
 */
export type DsDialogCloseReason = 'escape' | 'scrim' | 'back' | 'programmatic'
</script>

<script setup lang="ts">
// @experimental
// `DsDialogBlur` — a centred panel over a scrim that blurs the page behind
// it. This is the ONE place `backdrop-filter` enters the package: the scrim
// reads `--ds-scrim-bg` and `--ds-scrim-blur` (design-system.md §2b), a plain
// dim and `0px` in the shipped tokens. A host that sets the radius gets the blur.
//
// Do NOT use for a yes-or-no question (`DsConfirmDialog`), a refusal (`DsConflictDialog`)
// or a list to filter (`DsCommandPalette`), and not where a panel would do.
// `size` is a PANEL WIDTH (28 / 36 / 48rem), not the `DsSize` control scale.
//
// Mount `DsConfirmDialog` once in the app: `changes` asks through
// `useDsConfirm`. The modal mounts from opening until its leave animation ends
// (useDialogMount), so a dialog opened over another is above it. README "Dialogs" is the
// overview; the props and slots are documented below.
//
// Consumes: UModal (portal, focus trap, Escape, the 200ms ease-out fade),
// `--ds-scrim-bg`, `--ds-scrim-media-bg`, `--ds-scrim-blur`, `--ds-radius-surface`,
// `--ds-bg-elevated`, `--ds-border`, useCloseWatcher, useVisualViewport, useDsConfirm.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCloseWatcher } from '../composables/useCloseWatcher'
import { useDsConfirm } from '../composables/useDsConfirm'
import { useDialogMount } from '../composables/useDialogMount'
import { useVisualViewport } from '../composables/useVisualViewport'
import { FrozenSlot } from '../utils/frozenSlot'
import { focusRing } from '../utils/dsSemantics'
import { isInToast, keepOpenOnToastPress } from '../utils/overlay/toastPress'

const props = withDefaults(
  defineProps<{
    /**
     * Open state: a boolean, or the item shown (open while it is set, `null` on close, so
     * `v-model="selected"` works). Slots keep what they rendered while the dialog leaves, so they may
     * read the item without a check.
     */
    modelValue: unknown
    /** Panel width: 28 / 36 / 48rem. */
    size?: 'sm' | 'md' | 'lg'
    /**
     * Where the panel sits: `center` (the default) re-centres as its height
     * changes; `top` pins its top edge, so a filtered list shrinks downward
     * instead of jumping.
     */
    anchor?: 'center' | 'top'
    /** Escape and a scrim click close the dialog. */
    dismissible?: boolean
    /** Accessible name for the dialog. */
    label?: string
    /** `media` is a darker scrim, for a photo or video viewer; `dim` for everything else. */
    scrim?: 'dim' | 'media'
    /**
     * No padding around the default slot, for content that draws its own header, rules and footer
     * edge to edge.
     */
    flush?: boolean
    /**
     * No panel chrome, padding or width cap: the default slot is laid out over the scrim, centred
     * and kept inside the safe area. For a viewer; `size` and the header and footer slots do not
     * apply.
     */
    bare?: boolean
    /**
     * A form's editable values, as plain data (spread a Set or Map into an array: JSON drops their
     * contents). Once they differ from when the dialog opened, Escape, a scrim click and back ask
     * "Discard your changes?" first; the caller's own Cancel or Save does not. Only for a form that
     * drops its values on close. Unset, it never asks; set after opening, the comparison starts
     * then. Needs `DsConfirmDialog` mounted.
     */
    changes?: unknown
  }>(),
  {
    size: 'md',
    anchor: 'center',
    dismissible: true,
    scrim: 'dim',
    bare: false,
    flush: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: false | null]
  close: [reason: DsDialogCloseReason]
}>()

defineSlots<{
  /** The panel's content. */
  default(): unknown
  /** Above the content, ruled off from it. */
  header?(): unknown
  /** Below the content, ruled off from it. */
  footer?(): unknown
  /** Floating controls over the scrim, outside the panel, such as a viewer's arrows. `bare` only. */
  outside?(): unknown
}>()

const SIZE_CLASS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'sm:max-w-[28rem]',
  md: 'sm:max-w-[36rem]',
  lg: 'sm:max-w-[48rem]',
}

// Replaces the modal's centring offsets and its height cap, at both the base and `sm` widths. The cap
// is the screen less the top offset and, below the panel, 1rem and the home indicator.
const ANCHOR_TOP_CLASS =
  'translate-y-0 sm:translate-y-0 top-[max(10dvh,calc(env(safe-area-inset-top,0px)+1rem))] sm:top-[max(10dvh,calc(env(safe-area-inset-top,0px)+1rem))] max-h-[calc(100dvh-max(10dvh,calc(env(safe-area-inset-top,0px)+1rem))-1rem-env(safe-area-inset-bottom,0px))] sm:max-h-[calc(100dvh-max(10dvh,calc(env(safe-area-inset-top,0px)+1rem))-1rem-env(safe-area-inset-bottom,0px))]'

// Not truthiness: an item id of 0 or '' is an item shown.
const isOpen = computed(
  () => props.modelValue !== null && props.modelValue !== undefined && props.modelValue !== false,
)
const panel = ref<HTMLElement | null>(null)

// The body takes focus while it scrolls, so a keyboard can reach what is past its fold (axe's
// scrollable-region-focusable). A body that fits stays out of the tab order. It is measured
// on its own resize and on its content's, since a body at its cap keeps its size as it fills.
const body = ref<HTMLElement | null>(null)
const bodyContent = ref<HTMLElement | null>(null)
const bodyScrolls = ref(false)
let bodyObserver: ResizeObserver | undefined
watch([body, bodyContent], ([el, content]) => {
  bodyObserver?.disconnect()
  bodyObserver = undefined
  if (!el || typeof ResizeObserver === 'undefined') return
  bodyObserver = new ResizeObserver(() => {
    bodyScrolls.value = el.scrollHeight > el.clientHeight
  })
  bodyObserver.observe(el)
  if (content) bodyObserver.observe(content)
})

// `z-50` on the scrim and the panel: the modal sets no z-index of its own, so a host's fixed app bar
// at `z-50` would paint over it. Equal to that bar, the later of the two in the document wins, and a
// dialog is teleported after the page (see useDialogMount).
//
// The scrim is the overlay slot's class string, because the overlay is the
// element that covers the page: `--ds-scrim-bg` paints it and
// `--ds-scrim-blur` is the radius `backdrop-filter` reads. Nuxt UI's own
// `bg-elevated/75` drops out in the merge. The blur is not transitioned —
// only the overlay's opacity is, by the modal's own 200ms ease-out fade.
const SCRIM_CLASS: Record<'dim' | 'media', string> = {
  dim: 'z-50 bg-(--ds-scrim-bg) backdrop-blur-(--ds-scrim-blur)',
  media: 'z-50 bg-(--ds-scrim-media-bg) backdrop-blur-(--ds-scrim-blur)',
}

// Kept inside the notch and the home indicator: the panel's height and width give up the larger
// inset on each axis, since the modal centres it. All zero where the host sets no
// `viewport-fit=cover`. Written out whole: Tailwind reads the class names from this source, so one
// built from parts gets no rule.
const SAFE_CLASS =
  'max-h-[calc(100dvh-2rem-2*max(env(safe-area-inset-top,0px),env(safe-area-inset-bottom,0px)))] w-[calc(100vw-2rem-2*max(env(safe-area-inset-left,0px),env(safe-area-inset-right,0px)))]'
// `bare`: the content is the whole screen, and the wrapper inside it lays the viewer out.
const BARE_CLASS =
  'inset-0 h-dvh max-h-none w-auto max-w-none translate-x-0 translate-y-0 rounded-none border-0 bg-transparent shadow-none ring-0 sm:max-w-none sm:max-h-none overflow-visible'

const ui = computed(() => ({
  overlay: SCRIM_CLASS[props.scrim],
  // `divide-y-0` because the panel draws its own header and footer rules
  // from `--ds-border`; the modal's default divider is a Nuxt UI colour.
  content: props.bare
    ? `z-50 divide-y-0 ${BARE_CLASS}`
    : [
        'z-50 divide-y-0 overscroll-contain rounded-(--ds-radius-surface) border border-(--ds-border) bg-(--ds-bg-elevated)',
        SAFE_CLASS,
        SIZE_CLASS[props.size],
        props.anchor === 'top' ? ANCHOR_TOP_CLASS : '',
      ].join(' '),
}))

// The iOS keyboard covers the page's foot rather than shrinking it, so the dialog is centred in what
// is left, and a top-anchored one, which keeps its top edge, ends above the keyboard. Android shrinks the page itself and `lift` stays 0.
const view = useVisualViewport(() => isOpen.value)
const contentStyle = computed(() => {
  if (!view.lift) return undefined
  if (props.bare) return { height: `calc(100dvh - ${view.lift}px)` }
  return props.anchor === 'top'
    ? {
        maxHeight: `calc(100dvh - ${view.lift}px - max(10dvh, calc(env(safe-area-inset-top, 0px) + 1rem)) - 1rem)`,
      }
    : {
        maxHeight: `calc(100dvh - ${view.lift}px - 2rem)`,
        top: `calc((100dvh - ${view.lift}px) / 2)`,
      }
})

// Why the close reason is observed rather than taken from the modal: the
// modal reports THAT it closed, not what closed it. The keydown and pointerdown
// listeners are on the capture phase, so each records its reason before the
// dialog acts on the same event; the keyup one clears it. A press that a newer layer takes (a `DsConfirmDialog` over this
// dialog) is not recorded, and an Escape that closed nothing is forgotten on keyup, so
// neither is reported by a later programmatic close.
let reason: DsDialogCloseReason = 'programmatic'

/** No other dialog was opened after this one. */
function isTopLayer(): boolean {
  const mine = panel.value?.closest('[role=dialog]')
  const all = document.querySelectorAll('[role=dialog]')
  return !mine || all[all.length - 1] === mine
}

function onKeydownCapture(event: KeyboardEvent): void {
  if (props.dismissible && event.key === 'Escape' && isTopLayer()) reason = 'escape'
}

function onKeyupCapture(event: KeyboardEvent): void {
  if (event.key === 'Escape' && reason === 'escape') reason = 'programmatic'
}

function onPointerDownCapture(event: Event): void {
  if (!props.dismissible || !isTopLayer()) return
  const target = event.target
  // A press on a toast leaves the dialog open (see `content`).
  if (!panel.value || !(target instanceof Node) || isInToast(target)) return
  if (!panel.value.contains(target)) reason = 'scrim'
}

function listen(on: boolean): void {
  if (typeof document === 'undefined') return
  const keydown = onKeydownCapture as EventListener
  if (on) {
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('keyup', onKeyupCapture as EventListener, true)
    document.addEventListener('pointerdown', onPointerDownCapture, true)
  } else {
    document.removeEventListener('keydown', keydown, true)
    document.removeEventListener('keyup', onKeyupCapture as EventListener, true)
    document.removeEventListener('pointerdown', onPointerDownCapture, true)
  }
}

// `changes` as compared. An emptied field reads '' where it started null or missing (which JSON
// would drop), so all three compare as null.
const changesJson = () =>
  JSON.stringify(props.changes, (_, v) => (v === '' || v === undefined ? null : v))
// `changes` as the dialog opened; undefined while closed or unset.
const snapshot = ref<string>()
watch(
  () => isOpen.value && props.changes !== undefined,
  (comparing) => (snapshot.value = comparing ? changesJson() : undefined),
  // post: a later opening snapshots after that tick's other watchers, which often fill or reset the
  // form. A dialog mounted open snapshots at once, after its parent's setup.
  { immediate: true, flush: 'post' },
)
// Unsaved changes: `changes` differs from its snapshot. Undoing every edit clears it.
const dirty = computed(() => snapshot.value !== undefined && changesJson() !== snapshot.value)

const { confirm } = useDsConfirm()
const { mounted, afterLeave } = useDialogMount(() => isOpen.value)

// True from the close's emit until the next tick, so the watcher below does not announce the close
// again when the model follows.
let announced = false
let asking = false

/**
 * The person asked to close: Escape, the scrim, back. Asks first while there are unsaved changes,
 * then tells the parent, which may not follow (a dialog that stays open is the parent's choice).
 */
async function requestClose(why: DsDialogCloseReason): Promise<void> {
  if (!isOpen.value || asking) return
  if (dirty.value) {
    asking = true
    const discard = await confirm({
      title: 'Discard your changes?',
      message: 'What you entered will be lost.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      intent: 'warning',
    })
    asking = false
    if (!discard || !isOpen.value) return
  }
  announced = true
  emit('update:modelValue', typeof props.modelValue === 'boolean' ? false : null)
  emit('close', why)
  reason = 'programmatic'
  void nextTick(() => (announced = false))
}

const open = computed({
  get: () => isOpen.value,
  // The modal's own dismissals (Escape, a scrim click) land here with `false`.
  set: (value: boolean) => {
    if (value) return
    // While a close watcher is active the browser takes Escape to it as well. Letting the watcher
    // close this dialog (or the newer overlay it belongs to) answers Escape once, and the key's
    // default action must stay unprevented for the browser to send it.
    if (reason === 'escape' && backActive()) {
      reason = 'programmatic'
      return
    }
    void requestClose(reason)
  },
})

watch(
  isOpen,
  (now, wasOpen) => {
    if (now) {
      reason = 'programmatic'
      listen(true)
      return
    }
    listen(false)
    // `wasOpen` is undefined on the first run, so a dialog mounted closed
    // does not announce a close it never had.
    if (wasOpen && !announced) emit('close', 'programmatic')
    reason = 'programmatic'
  },
  { immediate: true },
)

// Android's back button or gesture; Escape also reaches the watcher (see useCloseWatcher).
const backActive = useCloseWatcher(
  () => isOpen.value && props.dismissible,
  () => void requestClose('back'),
  () => !dirty.value,
  () => void requestClose('back'),
)
// Cast: the modal's content prop type lists no `style` or listeners, though they land on the dialog
// element.
const content = computed(
  () => ({ style: contentStyle.value, onPointerDownOutside: keepOpenOnToastPress }) as never,
)

// The press that starts and ends on the empty frame is a tap outside; one that starts or ends in a
// viewer's content (a drag, a text selection) is not, though the browser sends its click to the frame.
let pressedOnFrame = false
let releasedOnFrame = false
function onFramePointerDown(event: PointerEvent): void {
  pressedOnFrame = event.target === event.currentTarget
}
function onFramePointerUp(event: PointerEvent): void {
  releasedOnFrame = event.target === event.currentTarget
}
function onFrameClick(event: MouseEvent): void {
  if (event.target !== event.currentTarget || !pressedOnFrame || !releasedOnFrame) return
  if (props.dismissible) void requestClose('scrim')
}

// `prefers-reduced-motion` turns the fade off at the source rather than
// overriding it with a class: `transition: false` drops the modal's
// animation utilities entirely, which is the only form that also removes
// the panel's scale-in.
const reducedMotion = ref(false)
let motionQuery: MediaQueryList | null = null

function syncMotion(): void {
  reducedMotion.value = motionQuery?.matches ?? false
}

onMounted(() => {
  if (typeof window === 'undefined' || !window.matchMedia) return
  motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  syncMotion()
  motionQuery.addEventListener('change', syncMotion)
})

onBeforeUnmount(() => {
  listen(false)
  motionQuery?.removeEventListener('change', syncMotion)
  bodyObserver?.disconnect()
})
</script>

<template>
  <UModal
    v-if="mounted"
    v-model:open="open"
    :title="label ?? ''"
    :dismissible="dismissible"
    :transition="!reducedMotion"
    :ui="ui"
    :content="content"
    @after:leave="afterLeave"
  >
    <template #content>
      <!-- The frame is the whole screen, so controls in #outside are inside the dialog for assistive tech. -->
      <div
        v-if="bare"
        class="flex size-full items-center justify-center pt-safe-4 pr-safe-4 pb-safe-4 pl-safe-4"
        @pointerdown="onFramePointerDown"
        @pointerup="onFramePointerUp"
        @click="onFrameClick"
      >
        <div
          ref="panel"
          data-ds-dialog-panel
          class="relative flex max-h-full min-w-0 flex-col items-center overflow-y-auto overscroll-contain"
        >
          <FrozenSlot :frozen="!isOpen"><slot /></FrozenSlot>
        </div>
        <FrozenSlot :frozen="!isOpen"><slot name="outside" /></FrozenSlot>
      </div>
      <div v-else ref="panel" data-ds-dialog-panel class="flex min-h-0 min-w-0 flex-col">
        <div v-if="$slots.header" class="border-b border-(--ds-border) px-4 py-3">
          <FrozenSlot :frozen="!isOpen"><slot name="header" /></FrozenSlot>
        </div>
        <div
          ref="body"
          class="min-h-0 min-w-0 overflow-y-auto overscroll-contain focus-visible:ring-inset"
          :class="[flush ? '' : 'p-4', focusRing]"
          :tabindex="bodyScrolls ? 0 : undefined"
        >
          <div ref="bodyContent">
            <FrozenSlot :frozen="!isOpen"><slot /></FrozenSlot>
          </div>
        </div>
        <div v-if="$slots.footer" class="border-t border-(--ds-border) px-4 py-3">
          <FrozenSlot :frozen="!isOpen"><slot name="footer" /></FrozenSlot>
        </div>
      </div>
    </template>
  </UModal>
</template>
