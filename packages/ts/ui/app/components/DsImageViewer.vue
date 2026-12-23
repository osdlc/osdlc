<script setup lang="ts">
// @experimental
// `DsImageViewer` — one image, centred in its box, with zoom: Fit (the
// default; it never enlarges), Actual size (100%), zoom out and in, Centre, and the scale
// shown on a small bar at the foot. ⌘ or Ctrl with the wheel, and a trackpad
// or touch pinch, zoom around the pointer. Larger than the box, a mouse or
// pen drag pans; touch pans natively. With the image focused, bare + and −
// zoom and 0 fits, and stop there. With a modifier they do nothing, so ⌘0
// and the host's other chords pass through.
//
// The full view of an image file. Do NOT use for thumbnails, inline note
// embeds, or two images compared in one box (Media's compare stage).
//
// It fetches nothing: the host hands it a loadable `src` (usually `blob:`)
// and sizes it — it fills its parent's height. `error` fires when the
// browser cannot decode the image: the viewer says so itself, and a host can
// show something else. `load` hands over the image's own size. The maths is
// `utils/imageZoom.ts`; the drag is `utils/panScroll.ts`.
//
// Consumes: surfaceClasses('overlay'), focusRing, DsButton, DsIconButton,
// `--ds-border`, `--ds-radius-sm`, `--ds-text-primary`, `--ds-text-secondary`.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { focusRing, surfaceClasses } from '../utils/dsSemantics'
import {
  anchorScroll,
  clampZoom,
  fitScale,
  scaleOf,
  stepZoom,
  wheelZoom,
  zoomKey,
  zoomLabel,
  type ImagePad,
  type ImageSize,
  type ImageZoom,
} from '../utils/imageZoom'
import { panScroll, type ScrollPos } from '../utils/panScroll'
import DsButton from './DsButton.vue'
import DsIconButton from './DsIconButton.vue'

const props = defineProps<{
  src: string
  name: string
  /** The opening zoom; Fit when left out. */
  initialZoom?: ImageZoom
}>()
const emit = defineEmits<{ error: []; load: [natural: ImageSize] }>()

/** Room around the image: the bottom keeps the zoom bar off it at Fit. */
const PAD: ImagePad = { x: 16, top: 16, bottom: 52 }
const stagePad = `${PAD.top}px ${PAD.x}px ${PAD.bottom}px`
const toolsClass = `absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-0.5 p-0.5 ${surfaceClasses('overlay')}`
const pressedClass = 'font-semibold text-(--ds-text-primary)'

const viewport = ref<HTMLElement | null>(null)
const img = ref<HTMLImageElement | null>(null)
const natural = ref({ w: 0, h: 0 })
/** The browser could not decode the image. */
const failed = ref(false)
const box = ref({ w: 0, h: 0 })
const zoom = ref<ImageZoom>(props.initialZoom ?? 'fit')
watch(
  () => props.src,
  () => {
    zoom.value = props.initialZoom ?? 'fit'
    natural.value = { w: 0, h: 0 }
    failed.value = false
  },
)

const fit = computed(() => fitScale(natural.value, box.value, PAD))
const scale = computed(() => scaleOf(zoom.value, fit.value))
const size = computed(() => ({
  w: Math.max(1, Math.round(natural.value.w * scale.value)),
  h: Math.max(1, Math.round(natural.value.h * scale.value)),
}))
const ready = computed(() => natural.value.w > 0 && scale.value > 0)
const label = computed(() => (ready.value ? zoomLabel(scale.value) : '—'))

/** An SVG with only a `viewBox` can report no size; it draws at CSS's default 300 × 150. */
const DEFAULT_SIZE = { w: 300, h: 150 }

function onLoad() {
  const el = img.value
  if (!el) return
  const own = el.naturalWidth > 0 && el.naturalHeight > 0
  const size = own ? { w: el.naturalWidth, h: el.naturalHeight } : { ...DEFAULT_SIZE }
  natural.value = size
  emit('load', { ...size })
}

function onError() {
  failed.value = true
  emit('error')
}

let resize: ResizeObserver | null = null
onMounted(() => {
  const el = viewport.value
  if (!el) return
  if (img.value?.complete && img.value.naturalWidth) onLoad()
  const measure = () => (box.value = { w: el.clientWidth, h: el.clientHeight })
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(measure)
    resize.observe(el)
  }
})
onBeforeUnmount(() => resize?.disconnect())

/** The image's place in the scrolled content and its drawn size. */
function rect() {
  const el = img.value
  return el
    ? { left: el.offsetLeft, top: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }
    : { left: 0, top: 0, w: 0, h: 0 }
}

/** Set the zoom, keeping the image point under `anchor` (the pane's centre by default) still. */
async function setZoom(next: ImageZoom, anchor?: { x: number; y: number }) {
  const el = viewport.value
  if (!el || !ready.value) return
  const at = anchor ?? { x: el.clientWidth / 2, y: el.clientHeight / 2 }
  const before = rect()
  const scroll = { left: el.scrollLeft, top: el.scrollTop }
  zoom.value = next === 'fit' ? 'fit' : clampZoom(next, scale.value)
  await nextTick()
  const s = anchorScroll(scroll, at, before, rect())
  el.scrollLeft = s.left
  el.scrollTop = s.top
}
const step = (dir: 'in' | 'out') => setZoom(stepZoom(scale.value, dir))

/** Scroll so the image's centre is the pane's centre. */
function centre() {
  const el = viewport.value
  if (!el) return
  const r = rect()
  el.scrollLeft = r.left + r.w / 2 - el.clientWidth / 2
  el.scrollTop = r.top + r.h / 2 - el.clientHeight / 2
}

// An image that opens larger than the pane opens on its centre.
watch(ready, (r) => {
  if (r) void nextTick(centre)
})

function pointIn(e: { clientX: number; clientY: number }) {
  const r = viewport.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function onWheel(e: WheelEvent) {
  // A trackpad pinch arrives as a wheel with Ctrl held.
  if (!(e.ctrlKey || e.metaKey) || !ready.value) return
  e.preventDefault()
  void setZoom(wheelZoom(scale.value, e.deltaY), pointIn(e))
}

function onKeydown(e: KeyboardEvent) {
  const act = zoomKey(e)
  if (!act) return
  e.preventDefault()
  e.stopPropagation()
  if (act === 'fit') void setZoom('fit')
  else void step(act)
}

// ── Drag to pan, and a two-finger pinch ───────────────────────────────

const overflows = computed(
  () =>
    ready.value &&
    (size.value.w + 2 * PAD.x > box.value.w || size.value.h + PAD.top + PAD.bottom > box.value.h),
)
let pan: { id: number; from: { x: number; y: number }; start: ScrollPos } | null = null
const panning = ref(false)
const touches = new Map<number, { x: number; y: number }>()
let pinch: { dist: number; scale: number } | null = null

const distance = () => {
  const [a, b] = [...touches.values()]
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
}

function onPointerDown(e: PointerEvent) {
  const el = viewport.value
  if (!el) return
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (touches.size === 2) pinch = { dist: distance(), scale: scale.value }
    return
  }
  if (!overflows.value || e.button !== 0) return
  pan = {
    id: e.pointerId,
    from: { x: e.clientX, y: e.clientY },
    start: { left: el.scrollLeft, top: el.scrollTop },
  }
  panning.value = true
  el.setPointerCapture?.(e.pointerId)
  el.focus({ preventScroll: true })
  e.preventDefault()
}
function onPointerMove(e: PointerEvent) {
  const el = viewport.value
  if (!el) return
  if (e.pointerType === 'touch') {
    if (!touches.has(e.pointerId)) return
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch && touches.size === 2 && pinch.dist > 0) {
      const [a, b] = [...touches.values()]
      const mid = pointIn({ clientX: (a!.x + b!.x) / 2, clientY: (a!.y + b!.y) / 2 })
      void setZoom(pinch.scale * (distance() / pinch.dist), mid)
    }
    return
  }
  if (!pan || e.pointerId !== pan.id) return
  const next = panScroll(
    pan.start,
    pan.from,
    { x: e.clientX, y: e.clientY },
    { left: el.scrollWidth - el.clientWidth, top: el.scrollHeight - el.clientHeight },
  )
  el.scrollLeft = next.left
  el.scrollTop = next.top
}
function onPointerEnd(e: PointerEvent) {
  touches.delete(e.pointerId)
  if (touches.size < 2) pinch = null
  if (pan?.id === e.pointerId) {
    pan = null
    panning.value = false
  }
}

defineExpose({ setZoom, centre })
</script>

<template>
  <div
    class="relative flex h-full min-h-0 flex-col"
    data-ds-image-viewer
    :data-ds-image-zoom="ready ? label : undefined"
  >
    <div
      ref="viewport"
      class="min-h-0 flex-auto touch-pan-x touch-pan-y overflow-auto focus-visible:ring-inset"
      :class="[focusRing, panning ? 'cursor-grabbing' : overflows ? 'cursor-grab' : '']"
      tabindex="0"
      role="group"
      :aria-label="`${name}, ${label}. + and − zoom, 0 fits.`"
      aria-keyshortcuts="Plus - 0"
      data-ds-image-viewport
      @wheel="onWheel"
      @keydown="onKeydown"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerEnd"
      @pointercancel="onPointerEnd"
    >
      <!-- At least the box's size, so a small image centres; as large as the image, so a big one scrolls whole. -->
      <div class="box-border flex h-max min-h-full w-max min-w-full" :style="{ padding: stagePad }">
        <img
          ref="img"
          :src="src"
          :alt="name"
          class="m-auto flex-none rounded-(--ds-radius-sm) ring-1 ring-(--ds-border) select-none"
          :class="{ invisible: !ready, hidden: failed }"
          :style="ready ? { width: `${size.w}px`, height: `${size.h}px` } : undefined"
          draggable="false"
          data-ds-attachment="image"
          @load="onLoad"
          @error="onError"
        />
        <p
          v-if="failed"
          class="m-auto text-center text-xs text-(--ds-text-secondary)"
          role="alert"
          data-ds-image-failed
        >
          {{ name }} cannot be shown here.
        </p>
      </div>
    </div>
    <div v-if="!failed" :class="toolsClass" role="toolbar" aria-label="Zoom" data-ds-image-tools>
      <DsIconButton
        icon="i-lucide-minus"
        ariaLabel="Zoom out"
        title="Zoom out (−)"
        intent="ghost"
        size="xs"
        data-ds-zoom="out"
        @click="step('out')"
      />
      <span
        class="ds-text-caption min-w-11 text-center text-(--ds-text-primary) tabular-nums"
        aria-live="polite"
        data-ds-zoom-label
      >
        {{ label }}
      </span>
      <DsIconButton
        icon="i-lucide-plus"
        ariaLabel="Zoom in"
        title="Zoom in (+)"
        intent="ghost"
        size="xs"
        data-ds-zoom="in"
        @click="step('in')"
      />
      <span class="mx-1 h-3.5 w-px bg-(--ds-border)" aria-hidden="true" />
      <DsButton
        intent="ghost"
        size="xs"
        :class="zoom === 'fit' ? pressedClass : 'text-(--ds-text-secondary)'"
        :aria-pressed="zoom === 'fit'"
        title="Fit (0)"
        data-ds-zoom="fit"
        @click="setZoom('fit')"
      >
        Fit
      </DsButton>
      <DsButton
        intent="ghost"
        size="xs"
        :class="zoom === 1 ? pressedClass : 'text-(--ds-text-secondary)'"
        :aria-pressed="zoom === 1"
        title="Actual size"
        data-ds-zoom="actual"
        @click="setZoom(1)"
      >
        Actual size
      </DsButton>
      <DsIconButton
        icon="i-lucide-locate-fixed"
        ariaLabel="Centre"
        title="Centre"
        intent="ghost"
        size="xs"
        data-ds-zoom="centre"
        @click="centre"
      />
    </div>
  </div>
</template>
