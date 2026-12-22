/** @experimental */
import { defineComponent, type VNode } from 'vue'

/**
 * Renders its default slot, and once `frozen` is true keeps showing what it rendered last instead of
 * rendering again. A dialog whose model is the item shown (`v-model="selected"`) goes on being drawn
 * for the length of its leave animation after the model is set to null, and the slot would read
 * `selected.name` of null; frozen, the panel fades out with the content it had.
 */
export const FrozenSlot = defineComponent({
  name: 'FrozenSlot',
  props: { frozen: Boolean },
  setup(props, { slots }) {
    let last: VNode[] | undefined
    return () => {
      if (props.frozen && last) return last
      last = slots.default?.()
      return last
    }
  },
})
