/** @experimental */
import { ref, watch } from 'vue'

/**
 * Mount a dialog's modal only from the moment it opens until its leave animation ends.
 *
 * The modal teleports to `<body>` and every modal sits at the same z-index, so the one whose teleport
 * was made last is on top, and a teleport is made when its owner mounts, not when it opens. A
 * `DsConfirmDialog` mounted once at the app root would sit beneath every dialog mounted after it.
 * Mounted on opening, a dialog opened over another is above it, whatever mounted first.
 *
 * @param isOpen - The open state.
 * @returns `mounted` for the modal's `v-if`, and `afterLeave` for its `after:leave` event.
 */
export function useDialogMount(isOpen: () => boolean) {
  const mounted = ref(isOpen())
  watch(isOpen, (open) => {
    if (open) mounted.value = true
  })
  function afterLeave(): void {
    if (!isOpen()) mounted.value = false
  }
  return { mounted, afterLeave }
}
