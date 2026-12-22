// `useSchemaHostField` — what every host's field for `DSchemaForm` (`DSchemaField`) wires the same
// way: `controlAttrs` for its controls, and `update:held` emitted each time whether it holds
// changes. The field draws its issues with `DSchemaIssues` under `issuesId`, and its message, if
// it has one, under `heldId`. Exported by `@determined/ui/headless`.
import { computed, useId, watch, type ComputedRef } from 'vue'

import type { DSchemaFieldProps } from '../utils/schemaForm'

/** The attributes each of a host's field's controls is bound to (`v-bind`). */
export interface DSchemaHostFieldAttrs {
  'aria-describedby': string | undefined
  'aria-invalid': true | undefined
}

export interface DSchemaHostField {
  /** The id of the field's issue list: `<DSchemaIssues :id="issuesId" :issues="issues" />`. */
  issuesId: string
  /** The id of the field's own message while it holds, such as "Write a whole number." */
  heldId: string
  /**
   * Described by the issues while there are any, and by the message while the field holds;
   * invalid on an issue of severity `error` and while the field holds.
   */
  controlAttrs: ComputedRef<DSchemaHostFieldAttrs>
}

export interface DSchemaHostFieldOptions {
  /** Whether the field holds input it has not written. A field that never holds leaves it out. */
  held?: () => boolean
}

export function useSchemaHostField(
  props: DSchemaFieldProps,
  emit: (event: 'update:held', holds: boolean) => void,
  options: DSchemaHostFieldOptions = {},
): DSchemaHostField {
  const held = options.held ?? (() => false)
  const issuesId = useId()
  const heldId = useId()
  watch(held, (holds) => emit('update:held', holds))
  const controlAttrs = computed<DSchemaHostFieldAttrs>(() => {
    const holds = held()
    const ids = [props.issues.length ? issuesId : '', holds ? heldId : ''].filter(Boolean)
    return {
      'aria-describedby': ids.length ? ids.join(' ') : undefined,
      'aria-invalid': holds || props.issues.some((i) => i.severity === 'error') || undefined,
    }
  })
  return { issuesId, heldId, controlAttrs }
}
