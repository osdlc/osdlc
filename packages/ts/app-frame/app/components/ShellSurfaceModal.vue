<script setup lang="ts">
// @experimental
/**
 * The BROWSER container for a detached surface.
 *
 * Mounted once from `layouts/default.vue`, beside `ShellPalette` and
 * `ShellContextMenuHost` — the frame's other two global overlay hosts — and
 * driven entirely by `useSurfaceOverlay()`. It renders whatever surface the
 * middleware put there, so it names no route and no domain either.
 *
 * # Two closes
 *
 *   - **overlaid** — the ordinary case. The navigation to the surface's route
 *     was CANCELLED, so the route underneath is still mounted and closing is
 *     just taking the dialog down. Back is untouched: the modal cost no history
 *     entry, the same reason walking the section nav uses `replace`.
 *   - **standalone** — the cold-load case. The address bar really is on the
 *     surface's route, because there was nothing to present over. Closing has
 *     to go somewhere, and it goes to the shell's root with `replace` — a
 *     `push` would leave Back pointing at the route we just closed.
 *
 * # The focus trap is a keydown, not a mutation observer
 *
 * Tab and Shift+Tab are intercepted and wrapped around the dialog's own
 * focusables, queried at the moment of the press rather than cached — a
 * settings pane swaps its whole body when the section changes, and a cached
 * list would be pointing at removed nodes. Focus goes INTO the dialog on open
 * (the first focusable, so a keyboard user lands on the section nav rather than
 * on a container), and back to the invoker on close (`closeSurfaceOverlay`).
 *
 * The keydown is bound on the modal's subtree AND on the document, for keys
 * that land on `<body>`. Focus falls to `<body>` whenever the focused control
 * is disabled under it — Save does exactly that while it is busy — and a
 * subtree-only listener would then see nothing: Escape would stop closing and
 * Tab would walk the page behind. The document half acts only on `<body>`
 * targets, so a key pressed in a popper portaled outside the modal (a select's
 * list, whose Escape closes just the list) is left alone. A key the modal acts
 * on (Escape, a wrapping Tab) also stops propagating, from either listener, so
 * a window-level handler cannot act on it a second time: `useKeybindings`
 * honours `defaultPrevented` only for a press in a text control, so a
 * `preventDefault` alone would not stop it.
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const overlay = useSurfaceOverlay()
const router = useRouter()

const dialog = ref<HTMLElement | null>(null)

/**
 * Everything tabbable inside the dialog, in DOM order, right now. `:disabled`
 * rather than `[disabled]`: a control inside a `<fieldset disabled>` (every
 * settings section, for a view-only viewer) has no attribute of its own, yet
 * the browser will not focus it.
 */
function focusables(): HTMLElement[] {
  const root = dialog.value
  if (!root) return []
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.getClientRects().length > 0)
}

function close() {
  // Read the flag BEFORE clearing it — `closeSurfaceOverlay` resets the state.
  const standalone = overlay.standalone
  closeSurfaceOverlay()
  if (standalone) void router.replace('/')
}

function onKeydown(event: KeyboardEvent) {
  // Nothing here is ours while the IME still holds the keystroke. Escape during
  // a composition CANCELS the pending characters — closing the whole surface
  // instead throws away what the user is halfway through typing, and there is
  // no getting it back. `keyCode === 229` covers the boundary events where
  // `compositionstart` arrives after this keydown, so `isComposing` is still
  // false. Inlined rather than the ui layer's `isImeKeydown` because this layer
  // names no design-system layer (see `nuxt.config.ts`), so that auto-import is
  // undefined in a host that composes none.
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    consume(event)
    close()
    return
  }
  if (event.key !== 'Tab') return
  const list = focusables()
  if (list.length === 0) return
  const first = list[0]!
  const last = list[list.length - 1]!
  const active = document.activeElement
  // The dialog itself is focusable (tabindex=-1), and Shift+Tab from it would
  // leave for the page behind, so it wraps like the first focusable.
  if (
    event.shiftKey &&
    (active === first || active === dialog.value || !dialog.value?.contains(active))
  ) {
    consume(event)
    last.focus()
  } else if (!event.shiftKey && (active === last || !dialog.value?.contains(active))) {
    consume(event)
    first.focus()
  }
}

/** The modal handled this key; nothing past it should. */
function consume(event: KeyboardEvent) {
  event.preventDefault()
  event.stopPropagation()
}

/** Keys that land on `<body>` because focus fell out of the dialog. */
function onDocumentKeydown(event: KeyboardEvent) {
  if (!overlay.surface) return
  if (event.target !== document.body && event.target !== document.documentElement) return
  onKeydown(event)
}

/** The surface's own query, which the modal owns while it is open. */
function onQuery(query: Record<string, string>) {
  overlay.query = query
}

async function focusIn() {
  await nextTick()
  ;(focusables()[0] ?? dialog.value)?.focus()
}

watch(
  () => overlay.surface,
  (surface) => {
    if (surface) void focusIn()
  },
)

// …and the cold case, which the watcher alone cannot cover: on a direct link
// the middleware opened the overlay BEFORE this component existed, so there is
// no change for a watcher to see. Without this the dialog boots unfocused:
// nothing inside it holds focus and assistive tech is not moved into it. The
// keys still work from `<body>`, through the document listener added here.
onMounted(() => {
  document.addEventListener('keydown', onDocumentKeydown)
  if (overlay.surface) void focusIn()
})

// The overlay state is module-level and outlives this component: clear it here
// rather than leave a surface open that nothing draws.
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocumentKeydown)
  if (overlay.surface) dismissSurfaceOverlay()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="overlay.surface"
      class="surface-modal"
      data-surface-modal
      :data-surface-modal-id="overlay.surface.id"
      :data-surface-modal-standalone="overlay.standalone ? 'true' : 'false'"
      @keydown="onKeydown"
    >
      <!-- The backdrop is a sibling, not a parent: a click on the dialog must
           not have to stop propagating to avoid closing the thing it is in. -->
      <div class="surface-modal__scrim" data-surface-modal-scrim @click="close" />
      <div
        ref="dialog"
        class="surface-modal__dialog"
        data-surface-modal-dialog
        role="dialog"
        aria-modal="true"
        :aria-label="overlay.surface.title"
        tabindex="-1"
      >
        <header class="surface-modal__bar">
          <h2 class="surface-modal__title">{{ overlay.surface.title }}</h2>
          <button
            type="button"
            class="surface-modal__close"
            data-surface-modal-close
            aria-label="Close"
            @click="close"
          >
            <UIcon name="i-lucide-x" class="surface-modal__close-glyph" />
          </button>
        </header>
        <div class="surface-modal__body">
          <component
            :is="overlay.surface.component as any"
            v-if="overlay.surface.component"
            :query="overlay.query"
            @update:query="onQuery"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.surface-modal {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
}

/* Poppers opened from inside the modal — a Nuxt UI select's list, a tooltip, a
   dropdown menu — are portaled to `<body>` in a Reka wrapper whose inline
   `z-index` is copied from its content, and Nuxt UI 4 sets none there, so the
   wrapper sits at `auto` (or, before Reka has measured, at nothing) and paints
   UNDER the `120` above. While a modal is open those are raised over it.
   `!important` because the value to beat is an inline style. Only an unset or
   `auto` value is raised: a popper whose content names its own z-index keeps
   it, and the `:has` keeps every popper's stacking as it was with no modal
   open. A select with `position: 'item-aligned'` renders a wrapper without the
   data attribute and is not covered; nothing in the frame uses that mode. */
:global(body:has([data-surface-modal]) [data-reka-popper-content-wrapper]:not([style*='z-index'])),
:global(body:has([data-surface-modal]) [data-reka-popper-content-wrapper][style*='z-index: auto']) {
  z-index: 121 !important;
}

/* The mock's Settings window floats over a dimmed desktop; here the thing
   being dimmed is the app itself, which is why the scrim is a flat wash rather
   than a blur — a blur over live panes reads as a rendering fault. */
.surface-modal__scrim {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--ds-text-primary) 32%, transparent);
}

.surface-modal__dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(860px, 100%);
  height: min(640px, 100%);
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--ds-border);
  /* `--ds-radius-surface`, the same token every other panel in the frame takes
     — this is a panel presented over the app, not an OS window, so it is not
     `--ds-radius-window`. */
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-surface);
  box-shadow: var(--ds-shadow-popover);
}

.surface-modal__dialog:focus {
  outline: none;
}

/* The modal's own title bar stands in for the OS chrome the desktop container
   gets for free — a name and a way out, and nothing else. */
.surface-modal__bar {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 8px 0 14px;
  height: var(--ds-titlebar-h, 46px);
  border-bottom: 1px solid var(--ds-border);
  background: var(--ds-bg-rail);
}

.surface-modal__title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.1px;
  color: var(--ds-text-primary);
}

.surface-modal__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--ds-radius-control);
  background: transparent;
  color: var(--ds-text-secondary);
  cursor: pointer;
}

.surface-modal__close:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

.surface-modal__close-glyph {
  width: 15px;
  height: 15px;
}

.surface-modal__body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
</style>
