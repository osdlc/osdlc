/**
 * `MermaidBlock` with its diagram theme bound to the app's dark mode.
 *
 * A routed override is called with `{ node, key }` and nothing else, so the
 * renderer's default entry can never set the theme prop; this binds it. Kept
 * at module scope: a component identity that changes per render remounts, and
 * mermaid re-runs a ~1MB lazy import and a full re-layout when it does — so
 * never wrap this inline in a computed map.
 *
 * @experimental
 */

import { defineComponent, h, type PropType } from 'vue'
import { MermaidBlock, type HastNode } from '@osdlc/markdown-render-vue'

export default defineComponent({
  name: 'MdMermaidBlock',
  props: {
    node: { type: Object as PropType<HastNode>, required: true },
  },
  setup(props) {
    // `.dark` on `<html>` is the only dark-mode switch.
    // Mermaid's built-in `dark` theme is the closest match to the palette;
    // its own theming API takes a whole variable set and is not owed here.
    const { isDark } = useDsTheme()
    return () => h(MermaidBlock, { node: props.node, theme: isDark.value ? 'dark' : 'default' })
  },
})
