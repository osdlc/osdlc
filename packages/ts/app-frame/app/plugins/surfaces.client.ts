// Client-only boot plugin: the frame's own detached surfaces (Settings, Help),
// registered through the SAME public `registerSurface` a host or an experience
// uses.
//
// There is no built-in `/settings` case inside the middleware — if the frame's
// own surface could not get in through the public surface, the surface would be
// wrong (extension contract §2b.1). The middleware looks a path up in this
// registry and knows nothing else, which is why a host that registers no
// surface never notices the mechanism exists: its `/settings` renders as the
// ordinary page it always was.
//
// `component` is the ONE implementation both containers mount —
// `ShellSurfaceModal` renders it in a browser, the route's page
// (`pages/settings.vue`, `pages/help.vue`) in a desktop surface window.
//
// Geometry is the desktop window's, not the modal's. Settings is sized for its
// two-column form, smaller than `openShellWindow`'s default because a settings
// window is a form, not a shell.
import SettingsSurface from '../components/SettingsSurface.vue'
import HelpSurface from '../components/HelpSurface.vue'
import { KEYBINDINGS_SECTION_ID } from '../composables/useKeybindingOverrides'
import { isDesktopRuntime } from '../utils/runtime'

export default defineNuxtPlugin(() => {
  const router = useRouter()
  const shellWindow = useShellWindow()

  // A surface window that is already open gets a re-request's query (a deep
  // link to `/settings?section=…`) over the channel, since raising it loads no
  // URL. The surface middleware stamps the window's identity back on.
  followSurfaceQuery(shellWindow, (to) => {
    void router.replace(to)
  })

  registerSurface({
    id: 'shell.settings',
    path: '/settings',
    title: 'Settings',
    component: SettingsSurface,
    width: 860,
    height: 640,
  })

  // The manual, assembled from whatever `contributes.docs` the product's
  // experiences bring (see `useDocs.ts`). Registered unconditionally: a
  // product whose experiences document nothing gets a surface that says so,
  // which is a better answer than a Help menu that does nothing.
  //
  // Wider and taller than Settings: a two-pane reader wants room for prose
  // beside its contents, where a settings form does not.
  registerSurface({
    id: 'shell.help',
    path: '/help',
    title: 'Help',
    component: HelpSurface,
    width: 960,
    height: 720,
  })

  // The surface this window IS, if any. Read after the registrations above,
  // which `ownSurface` looks the window's item up in. A window's identity is
  // fixed at boot, so the answer holds for the life of this realm.
  const own = ownSurface(shellWindow.value)?.id

  // Whether a surface verb can reach `surface` from this window. A desktop
  // surface window hands a different surface to its own OS window (see
  // `surface-presentation.global.ts`). A browser surface window (a web
  // detached-view popup) has no other window to hand it to, so the middleware
  // bounces the push back to the window's own route: there the verb would be a
  // bound chord that does nothing, and it is left out instead.
  const reaches = (surface: string): boolean =>
    own !== surface && (shellWindow.value.mode !== 'surface' || isDesktopRuntime())

  // Two reasons this is a registered COMMAND. It exists in every window that
  // `reaches` the settings surface, a desktop help or detached-view window
  // included, because the native menu is app-global and its Settings row must
  // work whichever window is in front. The settings window itself does not
  // register it: there, "open settings" would be a door back into the room you
  // are standing in, and an absent command is what keeps it off a palette and
  // makes the menu row a no-op. Not `windows`, which filters by MODE and would
  // drop the verb from every surface window, not just this one.
  // And it pushes `/settings` like every other entry point: the verb decides
  // nothing about presentation, the middleware does, so the desktop gets a
  // window and the browser a modal from ONE registration.
  if (reaches('shell.settings')) {
    usePlatform().commands.push({
      id: 'shell.openSettings',
      title: 'Settings: Open settings',
      keybinding: 'mod+,',
      run: () => {
        void router.push('/settings')
      },
    })
    // A product can hide the section (`appConfig.shell.hiddenSettings`).
    if (!useHiddenSettings().value.includes(KEYBINDINGS_SECTION_ID)) {
      usePlatform().commands.push({
        id: 'shell.openKeyboardShortcuts',
        title: 'Settings: Change keyboard shortcuts',
        run: () => {
          void router.push({ path: '/settings', query: { section: KEYBINDINGS_SECTION_ID } })
        },
      })
    }
  }

  // The verb behind the native Help menu item and every info button. It
  // carries no keybinding: the OS menu supplies the accelerator (⌘?) where
  // there is a menu to supply it.
  //
  // Absent in the help window itself, exactly as Settings is in its own, and
  // in a browser surface window, which cannot reach it.
  if (reaches('shell.help')) {
    usePlatform().commands.push({
      id: 'shell.openHelp',
      title: 'Help: Open the manual',
      run: () => {
        void router.push('/help')
      },
    })
  }
})
