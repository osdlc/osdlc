import { computed, ref, shallowRef } from 'vue'
import type { Meta, StoryObj } from '@storybook/vue3'
import '@osdlc/panes-vue/tokens.css'
import { PaneGroup, type PaneGroupController } from '@osdlc/panes-vue'
import '@osdlc/panes-vue/style.css'
import ShellPanelRegion from '@osdlc/app-frame/app/components/ShellPanelRegion.vue'
import {
  defineServiceKey,
  disposeModules,
  registerModule,
  useContributions,
} from '@osdlc/app-frame/app/composables/useContributions'
import { resetContextKeys, useContextKeys } from '@osdlc/app-frame/app/composables/useContextKeys'
import { usePanelRegion } from '@osdlc/app-frame/app/composables/usePanelRegion'
import { useKeybindings } from '@osdlc/app-frame/app/composables/useKeybindings'
import { resolveWindowCommands } from '@osdlc/app-frame/app/composables/useShellWindow'
import { provideAccess } from '@osdlc/app-frame/app/composables/useAccess'
import { parseWhen } from '@osdlc/app-frame/app/utils/when'
import { registerTabSource, TAB_COMMANDS } from '@osdlc/app-frame/app/composables/useTabSources'
import { ALL_PERMISSIONS } from '@osdlc/app-frame/app/utils/access'
import { matchChord } from '@osdlc/ui/app/utils/chords'
import TerminalLayoutPanel from '../app/components/TerminalPanel.vue'
import TerminalSettings from '../app/components/TerminalSettings.vue'
import { createWsTransport, type TerminalTransport } from '@osdlc/terminal-vue/core'
import {
  createTerminalModule,
  type TerminalFrameHost,
  type TerminalService,
  useTerminalRuntime,
} from '@osdlc/terminal-vue/module'
import { collapsedStore } from './frameGlobals.ts'
import './terminalHook.ts'

/**
 * The terminal module inside the real frame pieces: the module registry, the
 * keydown dispatcher, the bottom-panel region and `ShellPanelRegion`, with the
 * module's real code and a real shell behind `window.__TERMINAL_DEV` (the
 * loopback dev server, as in the other live stories). The Nuxt layer around
 * them (routing, the palette UI) is not here: `shell.commandPalette*` are
 * stand-ins with the frame's ids and chords that raise a visible marker.
 */
Object.assign(globalThis, {
  useWindowCommands: () => computed(() => windowCommands()),
})

/**
 * The runtime the story's chords resolve for. `InFrameDesktop` sets it, so the
 * desktop-only tab chords (close, reopen) are bound.
 */
let runtime: 'web' | 'desktop' = 'web'
const windowCommands = () =>
  resolveWindowCommands(
    useContributions().commands,
    {
      id: 'main',
      mode: 'workbench',
    } as never,
    { runtime, os: navigator.platform.includes('Mac') ? 'mac' : 'windows' },
  )

const meta = {
  title: 'terminal/Module',
  parameters: {
    layout: 'fullscreen',
    screenshot: { skip: 'needs the dev server' },
    a11y: { disable: true },
  },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const mac = navigator.platform.includes('Mac')

/**
 * The frame's workbench with the terminal module registered and the frame's
 * peer-tab commands. Needs `window.__TERMINAL_DEV`.
 */
export const InFrame: Story = {
  render: () => inFrame('web'),
}

/** `InFrame` with the desktop's chords, so ⌘W and ⇧⌘T close and reopen terminal tabs. */
export const InFrameDesktop: Story = {
  render: () => inFrame('desktop'),
}

function inFrame(on: 'web' | 'desktop') {
  runtime = on
  return {
    components: { PaneGroup, ShellPanelRegion },
    setup() {
      disposeModules()
      resetContextKeys()
      // The module needs the frame's `terminal` permission; a story grants it.
      provideAccess({
        load: async () => ({ context: 'webLocal', grant: 'admin', permissions: ALL_PERMISSIONS }),
      })
      const keys = useContextKeys()
      const ServiceKey = defineServiceKey<TerminalService>('terminal.service')
      const TransportKey = defineServiceKey<TerminalTransport>('terminal.transport')
      const palette = ref<string>()

      const dev = window.__TERMINAL_DEV
      registerModule({
        id: 'frame',
        title: 'frame',
        contributes: {
          commands: [
            {
              id: 'shell.commandPalette',
              title: 'View: Command Palette',
              keybinding: 'mod+k',
              run: () => void (palette.value = 'palette'),
            },
            {
              id: 'shell.commandPaletteCommands',
              title: 'View: Command Palette (commands)',
              keybinding: 'mod+shift+p',
              run: () => void (palette.value = 'commands'),
            },
            ...TAB_COMMANDS,
          ],
        },
      })
      registerModule({
        id: 'terminal-host',
        title: 'host',
        setup: (ctx) => {
          if (dev) ctx.provide(TransportKey, createWsTransport(dev.baseUrl, dev.token))
        },
      })

      const controller = shallowRef<PaneGroupController | null>(null)
      const region = usePanelRegion(controller, { store: collapsedStore })
      const host: TerminalFrameHost = {
        panelRegion: () => ({
          get visible() {
            return region.visible.value
          },
          get activeId() {
            return region.activeId.value
          },
          select: (id) => region.select(id),
          toggle: () => region.toggle(),
        }),
        commands: windowCommands,
        holds: (when, overrides) => parseWhen(when).evaluate((k) => overrides[k] ?? keys.get(k)),
        mac: () => mac,
        matches: (e, chord) =>
          matchChord(e, chord, mac ? 'mac' : 'windows', { allowEditable: true }),
        windowKey: () => 'story',
        tabSource: (source) =>
          registerTabSource({
            ...source,
            element: () => document.querySelector('[data-panel-id="terminal.panel"]'),
          }),
      }
      registerModule(
        createTerminalModule({
          keys: { service: ServiceKey, transport: TransportKey },
          host,
          panel: TerminalLayoutPanel,
          settingsPanel: TerminalSettings,
          storage: localStorage,
        }) as never,
      )

      useKeybindings()
      const bind = (instance: unknown) => {
        controller.value =
          (instance as { controller: PaneGroupController } | null)?.controller ?? null
      }

      const view = () => {
        const v = useTerminalRuntime().controller.activeView()
        if (!v) throw new Error('no terminal is showing')
        return v
      }
      const text = (): string => {
        const b = useTerminalRuntime().controller.activeView()?.term.buffer.active
        if (!b) return ''
        const lines: string[] = []
        for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
        return lines.join('\n')
      }
      window.__terminal = {
        text,
        tail: () => text(),
        metrics: () => view().metrics(),
        loseWebglContext: () => view().loseWebglContext(),
        webglContexts: () => 0,
        select: () => {},
        cols: () => view().term.cols,
        rows: () => view().term.rows,
      }
      ;(window as unknown as { __module: unknown }).__module = {
        panelVisible: () => region.visible.value,
        palette: () => palette.value ?? '',
        tabs: () => useTerminalRuntime().controller.layout().tabs.length,
        titles: () => {
          const { controller } = useTerminalRuntime()
          return controller.layout().tabs.map((t) => {
            const leaf = t.root.kind === 'leaf' ? t.root : undefined
            return controller.meta(leaf?.sessionId ?? '')?.title ?? ''
          })
        },
      }
      return { bind, region, panes: region.hydrate(), palette }
    },
    template: `
      <div style="height:100vh;background:var(--ds-bg-base);color:var(--ds-text-primary);">
        <PaneGroup :ref="bind" axis="column" :panes="panes">
          <template #content>
            <div style="padding:24px;">
              <h2 style="margin:0 0 8px;font-size:20px;">Stage</h2>
              <p style="color:var(--pane-header-fg);">Ctrl+\` toggles the terminal.</p>
              <p v-if="palette" data-testid="palette-open">Command palette: {{ palette }}</p>
            </div>
          </template>
          <template #panel>
            <ShellPanelRegion
              :panels="region.panels.value"
              :active-id="region.activeId.value"
              :maximized="region.maximized.value"
              @select="region.select"
              @maximize="region.toggleMaximize"
              @collapse="region.toggle"
            />
          </template>
        </PaneGroup>
      </div>`,
  }
}
