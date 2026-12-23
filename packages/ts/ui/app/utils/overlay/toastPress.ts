/**
 * Lets a press on a toast leave the dialog under it open. The toast stack is outside every dialog's
 * element, so a dialog takes a press on it for a press outside.
 *
 * In a subdirectory with no `index.ts` on purpose: Nuxt auto-imports only the top level of `utils/`,
 * so these internal names do not become globals in every app that extends the layer. Import them by
 * path.
 */

/** Whether `target` is in a `DsToast` card, which carries `data-ds-toast`. */
export function isInToast(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-ds-toast]') !== null
}

/** For a modal's `content.onPointerDownOutside`: cancel the dismissal when the press is on a toast. */
export function keepOpenOnToastPress(event: CustomEvent<{ originalEvent: Event }>): void {
  if (isInToast(event.detail.originalEvent.target)) event.preventDefault()
}
