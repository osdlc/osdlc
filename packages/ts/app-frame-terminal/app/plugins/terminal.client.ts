// Registers the terminal with the frame: a small module that provides the host
// transport, and the terminal module itself, which waits for it (`inject`).
//
// Transport, first match wins:
// 1. Tauri IPC on the desktop.
// 2. `window.__TERMINAL_DEV` (`{ baseUrl, token }`): the loopback dev server, the
//    convention the package's stories and Playwright specs use; honoured only for
//    a loopback baseUrl (`app/utils/terminalDev.ts`).
// 3. A browser the frame lets use the terminal (`can('terminal')`: an admin web
//    link, or a loopback server without tokens): the page's own origin, in token
//    mode when it serves `/api/terminal/token` and in cookie mode (the web-access
//    cookie authenticates) when that is a 404 (`connectBrowserTransport`).
// With none there is no transport and the terminal module contributes nothing;
// without the permission the module is absent from the frame anyway
// (`requiresPermissions`).
import { Channel, invoke } from '@tauri-apps/api/core'
import { watch } from 'vue'
import {
  connectBrowserTransport,
  createTauriTransport,
  createWsTransport,
  isTauri,
  lazyTransport,
} from '@osdlc/terminal-vue/core'
import {
  TERMINAL_PANEL_ID,
  createTerminalModule,
  type TerminalFrameHost,
} from '@osdlc/terminal-vue/module'
import TerminalPanel from '../components/TerminalPanel.vue'
import TerminalSettings from '../components/TerminalSettings.vue'
import { acceptTerminalDev, type TerminalDev } from '../utils/terminalDev.ts'
import { TerminalServiceKey, TerminalTransportKey } from '../utils/terminalKeys.ts'

export default defineNuxtPlugin(() => {
  registerModule(
    defineModule({
      id: 'terminal-host',
      title: 'Terminal host connection',
      // As the terminal module's own: without the permission the frame leaves
      // this out of the status bar's experience count too.
      requiresPermissions: ['terminal'],
      setup(ctx) {
        if (isTauri()) {
          ctx.provide(TerminalTransportKey, createTauriTransport({ invoke, Channel }))
          return
        }
        const dev = acceptTerminalDev(
          (window as unknown as { __TERMINAL_DEV?: TerminalDev }).__TERMINAL_DEV,
          // oxlint-disable-next-line no-console
          (message) => console.warn(message),
        )
        if (dev) {
          ctx.provide(TerminalTransportKey, createWsTransport(dev.baseUrl, dev.token))
          return
        }
        // The access state loads lazily, so follow it: the transport appears when
        // the grant arrives and goes if it is withdrawn. It picks its mode on first use.
        ctx.effect(() => {
          let withdraw: (() => void) | undefined
          const stop = watch(
            () => can('terminal'),
            (allowed) => {
              withdraw?.()
              withdraw = allowed
                ? ctx.provide(
                    TerminalTransportKey,
                    lazyTransport(() => connectBrowserTransport(window.location.origin)),
                  )
                : undefined
            },
            { immediate: true },
          )
          return () => {
            stop()
            withdraw?.()
          }
        })
      },
    }),
  )

  const entries = useKeybindingRegistry()
  const keys = useContextKeys()
  const os = useDsOs().os
  const shellWindow = useShellWindow()
  const activeRegion = useActivePanelRegion()
  const viewHost = useViewHost()
  const contextMenu = useContextMenu()

  const host: TerminalFrameHost = {
    panelRegion() {
      const region = activeRegion.value
      if (!region) return null
      return {
        get visible() {
          return region.visible.value
        },
        get activeId() {
          return region.activeId.value
        },
        select: (id) => region.select(id),
        toggle: () => region.toggle(),
      }
    },
    // `editable: false`: a terminal is no text control to the frame's rule. Which
    // chords leave it for the app is the skip-shell set's decision.
    pickCommand: (event, context) =>
      pickPress(entries.value, event, os.value, {
        editable: false,
        handled: false,
        lookup: (key) => context[key] ?? keys.get(key),
      })?.command,
    mac: () => os.value === 'mac',
    windowKey: () => shellWindow.value.id,
    detach: {
      window() {
        const view = parseViewItem(shellWindow.value.item)
        return view?.contribution === TERMINAL_PANEL_ID
          ? { instanceKey: view.instanceKey }
          : undefined
      },
      canDetach: (key) => viewHost.canDetach(TERMINAL_PANEL_ID, key),
      detach: (key) => viewHost.detach(TERMINAL_PANEL_ID, key),
      hidden: () => viewHost.hiddenInstances(TERMINAL_PANEL_ID),
    },
    // The panel body carries `data-panel-id`, here and in a detached window.
    tabSource: (source) =>
      registerTabSource({
        ...source,
        element: () => document.querySelector(`[data-panel-id="${TERMINAL_PANEL_ID}"]`),
      }),
    openContextMenu: (type, subject, x, y) => contextMenu.openFor(type, subject, x, y),
    // Every window has its own settings store; the shell channel keeps them in
    // step (a Tauri webview gets no `storage` event from another).
    shared: {
      publish: (topic) => publishShell(topic),
      subscribe: (topic, handler) => subscribeShell(topic, () => handler()),
    },
  }

  registerModule(
    defineModule(
      createTerminalModule({
        keys: { service: TerminalServiceKey, transport: TerminalTransportKey },
        host,
        panel: TerminalPanel,
        settingsPanel: TerminalSettings,
        storage: localStorage,
        defaultCwd: () => subjectDirectory(),
      }),
    ),
  )
})
