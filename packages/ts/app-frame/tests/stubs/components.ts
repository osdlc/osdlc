/** Stand-ins for the Nuxt `#components` the frame's SFCs import. */
import { defineComponent, h } from 'vue'

export const UIcon = defineComponent({
  props: { name: { type: String, default: '' } },
  setup: (props) => () => h('i', { 'data-icon': props.name }),
})
