import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import type { Meta, StoryObj } from '@storybook/vue3'
import '@osdlc/panes-vue/tokens.css'
import { PaneGroup, type PaneGroupController } from '@osdlc/panes-vue'
import '@osdlc/panes-vue/style.css'
import DetachedViewFrame from '@osdlc/app-frame/app/components/DetachedViewFrame.vue'
import ShellPanelRegion from '@osdlc/app-frame/app/components/ShellPanelRegion.vue'
import {
  defineServiceKey,
  disposeModules,
  registerModule,
  useContributions,
} from '@osdlc/app-frame/app/composables/useContributions'
import { resetContextKeys, useContextKeys } from '@osdlc/app-frame/app/composables/useContextKeys'
import {
  createDetachedView,
  setViewWindowOpener,
  useViewHost,
} from '@osdlc/app-frame/app/composables/useDetachedViews'
import { createFrameBus } from '@osdlc/app-frame/app/composables/useFrameBus'
import { usePanelRegion } from '@osdlc/app-frame/app/composables/usePanelRegion'
import { useKeybindings } from '@osdlc/app-frame/app/composables/useKeybindings'
import {
  openShellWindow,
  resolveWindowCommands,
} from '@osdlc/app-frame/app/composables/useShellWindow'
import {
  VIEW_QUERY,
  afterFirstPaint,
  parseViewItem,
  parseViewState,
} from '@osdlc/app-frame/app/utils/detachedView'
import { provideAccess } from '@osdlc/app-frame/app/composables/useAccess'
import { parseWhen } from '@osdlc/app-frame/app/utils/when'
import { ALL_PERMISSIONS } from '@osdlc/app-frame/app/utils/access'
import { matchChord } from '@osdlc/ui/app/utils/chords'
import TerminalPanel from '../app/components/TerminalPanel.vue'
import TerminalSettings from '../app/components/TerminalSettings.vue'
import { createWsTransport, type TerminalTransport } from '@osdlc/terminal-vue/core'
import {
  TERMINAL_PANEL_ID,
  createTerminalModule,
  useTerminalRuntime,
  type TerminalFrameHost,
  type TerminalService,
} from '@osdlc/terminal-vue/module'
import { collapsedStore } from './frameGlobals.ts'
import './terminalHook.ts'

/**
 * The terminal panel detaching into a second browser window and
 * docking back, with the frame's real view host, bus, detached view and panel
 * region, the module's real code and a real shell behind `window.__TERMINAL_DEV`.
 *
 * `Main` is the workbench window. Its terminal panel, or one tab, moves to a new
 * browser window (`window.open`, over `BroadcastChannel`); that window is the
 * `Detached` story, so two live pages run the protocol against each other. The
 * Nuxt layer around the frame (routing, the palette UI, the Tauri windows) is not
 * here: the desktop path is not exercised by this story.
 */
Object.assign(globalThis, {
  useWindowCommands: () =>
    computed(() =>
      resolveWindowCommands(
        useContributions().commands,
        {
          id: 'main',
          mode: 'workbench',
        } as never,
        { runtime: 'web', os: navigator.platform.includes('Mac') ? 'mac' : 'windows' },
      ),
    ),
})

const meta = {
  title: 'terminal/Detach',
  parameters: {
    layout: 'fullscreen',
    screenshot: { skip: 'needs the dev server' },
    a11y: { disable: true },
  },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const mac = navigator.platform.includes('Mac')

/** The detached window's story URL: this story's `iframe.html`, with the host's query appended. */
function detachedStoryUrl(hostUrl: string): string {
  const query = hostUrl.slice(hostUrl.indexOf('?') + 1)
  return `iframe.html?id=terminal-detach--detached&viewMode=story&${query}`
}

/** The module registered in this window's registry, over `window.__TERMINAL_DEV`. */
function registerTerminal(
  windowKey: string,
  frame: Pick<TerminalFrameHost, 'panelRegion' | 'detach'>,
): void {
  disposeModules()
  resetContextKeys()
  // The module needs the frame's `terminal` permission; a story grants it.
  provideAccess({
    load: async () => ({ context: 'webLocal', grant: 'admin', permissions: ALL_PERMISSIONS }),
  })
  const keys = useContextKeys()
  const ServiceKey = defineServiceKey<TerminalService>('terminal.service')
  const TransportKey = defineServiceKey<TerminalTransport>('terminal.transport')
  const dev = window.__TERMINAL_DEV
  registerModule({
    id: 'terminal-host',
    title: 'host',
    setup: (ctx) => {
      if (dev) ctx.provide(TransportKey, createWsTransport(dev.baseUrl, dev.token))
    },
  })
  const host: TerminalFrameHost = {
    ...frame,
    commands: () =>
      resolveWindowCommands(
        useContributions().commands,
        {
          id: 'main',
          mode: 'workbench',
        } as never,
        { runtime: 'web', os: navigator.platform.includes('Mac') ? 'mac' : 'windows' },
      ),
    holds: (when, overrides) => parseWhen(when).evaluate((k) => overrides[k] ?? keys.get(k)),
    mac: () => mac,
    matches: (e, chord) => matchChord(e, chord, mac ? 'mac' : 'windows', { allowEditable: true }),
    windowKey: () => windowKey,
  }
  registerModule(
    createTerminalModule({
      keys: { service: ServiceKey, transport: TransportKey },
      host,
      panel: TerminalPanel,
      settingsPanel: TerminalSettings,
      storage: localStorage,
    }) as never,
  )
}

function installTerminalHook(): void {
  const text = (): string => {
    const b = useTerminalRuntime().controller.activeView()?.term.buffer.active
    if (!b) return ''
    const lines: string[] = []
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
    return lines.join('\n')
  }
  const view = () => {
    const v = useTerminalRuntime().controller.activeView()
    if (!v) throw new Error('no terminal is showing')
    return v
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
}

/** The workbench window: the panel (or a tab) can leave it. Needs `window.__TERMINAL_DEV`. */
export const Main: Story = {
  render: () => ({
    components: { PaneGroup, ShellPanelRegion },
    setup() {
      setViewWindowOpener((options) =>
        openShellWindow({ ...options, url: detachedStoryUrl(options.url) }),
      )
      const viewHost = useViewHost()
      const controller = shallowRef<PaneGroupController | null>(null)
      const region = usePanelRegion(controller, { store: collapsedStore })
      registerTerminal('story-main', {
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
        detach: {
          window: () => undefined,
          canDetach: (key) => viewHost.canDetach(TERMINAL_PANEL_ID, key),
          detach: (key) => viewHost.detach(TERMINAL_PANEL_ID, key),
          hidden: () => viewHost.hiddenInstances(TERMINAL_PANEL_ID),
        },
      })
      useKeybindings()
      installTerminalHook()
      window.__detach = {
        panel: () => viewHost.detach(TERMINAL_PANEL_ID),
        hidden: () => viewHost.hiddenInstances(TERMINAL_PANEL_ID),
      }
      ;(window as unknown as { __module: unknown }).__module = {
        panelVisible: () => region.visible.value,
        tabs: () => useTerminalRuntime().controller.layout().tabs.length,
        panelListed: () => region.panels.value.some((p) => p.id === TERMINAL_PANEL_ID),
      }
      const bind = (instance: unknown) => {
        controller.value =
          (instance as { controller: PaneGroupController } | null)?.controller ?? null
      }
      return { bind, region, panes: region.hydrate() }
    },
    template: `
      <div style="height:100vh;--ds-bg-stage:var(--pane-surface,#fff);--ds-text-primary:var(--pane-fg,#111827);--ds-accent:#3b82f6;background:var(--pane-surface);color:var(--ds-text-primary);">
        <PaneGroup :ref="bind" axis="column" :panes="panes">
          <template #content>
            <div style="padding:24px;">
              <h2 style="margin:0 0 8px;font-size:20px;">Stage</h2>
              <p style="color:var(--pane-header-fg);">Ctrl+\` toggles the terminal.</p>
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
  }),
}

/** The detached window: boots from the query the main window built, attaches, then reports in. */
export const Detached: Story = {
  render: () => ({
    components: { DetachedViewFrame },
    setup() {
      const params = new URLSearchParams(window.location.search)
      const item = params.get('item') ?? `view.${TERMINAL_PANEL_ID}.main`
      const view = parseViewItem(item)!
      const windowId = `surface-${item.replace(/\W/g, '_')}`
      registerTerminal(windowId, {
        panelRegion: () => null,
        detach: {
          window: () => ({ instanceKey: view.instanceKey }),
          canDetach: () => false,
          detach: async () => 'unavailable',
          hidden: () => [],
        },
      })
      installTerminalHook()
      const bus = createFrameBus()
      const detached = createDetachedView({
        bus,
        panels: () => useContributions().panels,
        windowId,
        view,
        params: parseViewState(params.get(VIEW_QUERY.state) ?? undefined),
        closeWindow: () => window.close(),
      })
      window.addEventListener('pagehide', () => detached.unload(), { once: true })
      window.__detach = {
        panel: async () => 'unavailable',
        hidden: () => [],
        dock: () => detached.dock(),
        painted: false,
      }

      // The module registers its panel as it settles; restore, then mount, then
      // wait for the panel's own readiness (its sessions attached) before reporting.
      const panel = ref(detached.panel)
      const ready = ref(false)
      watch(
        () => useContributions().panels.find((p) => p.id === view.contribution),
        async (found) => {
          if (!found || ready.value) return
          panel.value = found
          detached.restore()
          ready.value = true
          await nextTick()
          afterFirstPaint(async () => {
            await found.ready?.(view.instanceKey).catch(() => {})
            detached.reportPainted()
            window.__detach!.painted = true
          })
        },
        { immediate: true },
      )
      return { panel, ready, detached }
    },
    template: `
      <div style="height:100vh;--ds-bg-stage:var(--pane-surface,#fff);--ds-text-primary:var(--pane-fg,#111827);--ds-accent:#3b82f6;background:var(--pane-surface);color:var(--ds-text-primary);">
        <DetachedViewFrame v-if="panel" :panel="panel" :ready="ready" @dock="detached.dock()" />
      </div>`,
  }),
}
