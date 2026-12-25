import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue'

import { RESULT_COUNT_DELAY_MS } from '../resultCount.ts'

/**
 * Text for a polite live region that trails `text` by {@link RESULT_COUNT_DELAY_MS}. `null`
 * clears it at once: loading is silent, and an error announces itself.
 */
export function useResultAnnouncement(text: () => string | null): Readonly<Ref<string>> {
  const announcement = ref(text() ?? '')
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(text, (next) => {
    clearTimeout(timer)
    if (next === null) announcement.value = ''
    else timer = setTimeout(() => (announcement.value = next), RESULT_COUNT_DELAY_MS)
  })
  onScopeDispose(() => clearTimeout(timer))
  return readonly(announcement)
}
