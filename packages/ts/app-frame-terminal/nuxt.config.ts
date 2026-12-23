import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The Nuxt layer root: a frame host (one that extends `@osdlc/app-frame`) extends
// `@osdlc/app-frame-terminal` and gets the terminal frame module (`app/plugins/`) and its
// panel from `app/components/` by Nuxt's own layer convention. The terminal
// itself is `@osdlc/terminal-vue`: a host without the frame does not extend the
// layer, it imports `<TerminalView>` from `@osdlc/terminal-vue/view` and the
// styles and token mapping itself.
const layerDir = dirname(fileURLToPath(import.meta.url))

// Resolved from this layer's require context: pnpm's isolated linker keeps this
// package's dependencies invisible from a consuming product that does not
// depend on `@osdlc/terminal-vue` itself.
const terminalStyle = createRequire(import.meta.url).resolve('@osdlc/terminal-vue/style.css')

export default {
  // `@osdlc/terminal-vue` ships its xterm stylesheet in `style.css`; the
  // mapping puts the app's design tokens behind the `--terminal-*` variables.
  css: [terminalStyle, join(layerDir, 'app/assets/terminal-theme.css')],
}
