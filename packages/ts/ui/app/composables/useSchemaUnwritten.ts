// `useSchemaUnwritten` — tells `DSchemaForm` what one of its parts shows that is not in the value
// (`DSchemaUnwritten`), by a token of the part's own: two parts can be at one pointer for a moment,
// as while a list's rows move. The form hears again when the pointer or the source changes, and
// hears that the part holds nothing once it is unmounted.
import { onBeforeUnmount, watch } from 'vue'

import type { DSchemaFormContext, DSchemaUnwritten } from '../utils/schemaForm'

export function useSchemaUnwritten(
  form: DSchemaFormContext,
  pointer: () => string,
  /** What the part holds, or undefined while it holds nothing. */
  source: () => DSchemaUnwritten['source'] | undefined,
): void {
  const token = {}
  watch([pointer, source], ([at, held]) =>
    form.unwritten(token, held === undefined ? undefined : { pointer: at, source: held }),
  )
  onBeforeUnmount(() => form.unwritten(token, undefined))
}
