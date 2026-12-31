// A long press is a finger's right-click. WebKit on an iPad reports none, so
// this asks for the menu itself: it sends a `contextmenu` event to what is under
// the finger, and every element that handles a right-click needs no change.

/** How long a finger rests before it counts, in ms. What iOS and Android use. */
const HOLD_MS = 500
/** How far it may slip meanwhile, in px. More is a scroll or a drag. */
const SLIP_PX = 10
/** How long after the finger lifts the browser may still send its mouse events, in ms. */
const AFTER_MS = 500

/**
 * Open context menus by a long press of a finger or a pen, in the whole window.
 *
 * It takes the press only when a `contextmenu` handler did, which it reads from
 * `preventDefault()`. Then the lifting finger clicks nothing. Otherwise the
 * press stays the browser's, e.g. to select text. A press in a text field or an
 * editor is always the browser's.
 *
 * Returns the function that stops it. The frame installs it once, in
 * `plugins/long-press.client.ts`.
 *
 * @experimental
 */
export function installLongPress(target: Window = window): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let press: { el: Element; id: number; x: number; y: number } | null = null
  /** The menu is open and the finger is still down, or has just lifted. */
  let taken = false
  let release: ReturnType<typeof setTimeout> | undefined

  function cancel() {
    clearTimeout(timer)
    press = null
  }

  function letGo() {
    clearTimeout(release)
    taken = false
  }

  function onDown(event: PointerEvent) {
    // A second finger makes it a pinch.
    cancel()
    letGo()
    if (event.pointerType === 'mouse' || !event.isPrimary) return
    const el = event.target
    if (!(el instanceof Element) || isEditable(el)) return
    press = { el, id: event.pointerId, x: event.clientX, y: event.clientY }
    timer = setTimeout(() => {
      press = null
      if (!el.isConnected) return
      const menu = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        composed: true,
        button: 2,
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
      })
      el.dispatchEvent(menu)
      taken = menu.defaultPrevented
    }, HOLD_MS)
  }

  function onMove(event: PointerEvent) {
    if (!press || event.pointerId !== press.id) return
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLIP_PX) cancel()
  }

  function onUp() {
    cancel()
    if (taken) release = setTimeout(letGo, AFTER_MS)
  }

  /** The mouse events a browser makes up from the tap would close the menu or open the row. */
  function swallow(event: Event) {
    // `detail` is 0 for a click by the keyboard or a script.
    if (!taken || (event.type === 'click' && (event as MouseEvent).detail === 0)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.type === 'click') letGo()
  }

  /** Only what moves the pressed element counts, not a log that scrolls by itself elsewhere. */
  function onScroll(event: Event) {
    if (press && event.target instanceof Node && event.target.contains(press.el)) cancel()
  }

  /** Android does send `contextmenu` for a long press. One of the two is enough. */
  function onContextMenu(event: Event) {
    if (!event.isTrusted) return
    if (taken) swallow(event)
    else cancel()
  }

  const listeners: Array<[string, (event: never) => void, AddEventListenerOptions]> = [
    ['pointerdown', onDown, { capture: true, passive: true }],
    ['pointermove', onMove, { capture: true, passive: true }],
    ['pointerup', onUp, { capture: true, passive: true }],
    ['pointercancel', onUp, { capture: true, passive: true }],
    ['scroll', onScroll, { capture: true, passive: true }],
    ['touchend', swallow, { capture: true, passive: false }],
    ['mousedown', swallow, { capture: true }],
    ['mouseup', swallow, { capture: true }],
    ['click', swallow, { capture: true }],
    ['contextmenu', onContextMenu, { capture: true }],
  ]
  for (const [type, fn, options] of listeners) {
    target.addEventListener(type, fn as EventListener, options)
  }
  return () => {
    cancel()
    letGo()
    for (const [type, fn, options] of listeners) {
      target.removeEventListener(type, fn as EventListener, options)
    }
  }
}

function isEditable(el: Element): boolean {
  return !!el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
}
