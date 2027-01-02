# @osdlc/app-frame

A Nuxt layer for the frame of a desktop-style app. It gives you a sidebar, a title bar, a command palette and resizable panes. It also gives you registries that your modules fill in: commands, panels, settings, context menus and deep links. A module is a plain object. You register it, and the frame draws its parts.

Use it when you build an app out of several modules and want one shell for all of them. Do not use it for a single page. Do not use it as a design system. The look comes from [`@osdlc/ui`](https://github.com/osdlc/osdlc/tree/main/packages/ts/ui), which the layer extends.

The layer reads data only through a transport that your app provides. It knows no backend.

## Install

```sh
npm install @osdlc/app-frame
```

The package is a Nuxt layer and ships TypeScript and Vue source. Nuxt compiles it in your app. It needs these peer dependencies:

| Peer          | Range     |
| ------------- | --------- |
| `nuxt`        | `^4.7.1`  |
| `@nuxt/ui`    | `^4.13.3` |
| `vue`         | `^3.5.2`  |
| `tailwindcss` | `^4.1.0`  |

The five `@tauri-apps/*` packages are optional peers: `api`, `plugin-deep-link`, `plugin-dialog`, `plugin-notification` and `plugin-opener`. Install them when your app runs in a Tauri 2 window. Without them the frame runs in a browser. It supports current browsers. Node 22 or later runs the tests.

## Quick start

Extend the layer in `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  extends: ['@osdlc/app-frame'],
})
```

The layer extends `@osdlc/ui` for you. It sets `ssr: false`, because the frame is a client app.

Register a module in a Nuxt plugin, for example `plugins/modules.client.ts`:

```ts
import { defineModule, registerModule } from '@osdlc/app-frame/src/registry.ts'

const notes = defineModule({
  id: 'notes',
  title: 'Notes',
  contributes: {
    commands: [{ id: 'notes.new', title: 'New note', keybinding: 'mod+n', run: () => {} }],
  },
})

export default defineNuxtPlugin(() => {
  registerModule(notes)
})
```

The new command shows in the command palette, and `mod+n` runs it.

Set the product name in `app.config.ts`:

```ts
export default defineAppConfig({
  product: { name: 'My app' },
})
```

Runnable versions of these snippets are in [`examples/`](./examples/). The test suite runs them.

## What it does

- **Module registry.** `registerModule` adds a module and `unregister()` on its handle removes it. A module can have `setup`, services that other modules inject, and a state that follows its dependencies.
- **Commands and keybindings.** A command has a `keybinding` and a `when` clause over context keys such as `activeModule == 'notes'`. The frame picks one command per key press. A command can have several chords, a person can change them in Settings, and `findChordConflicts` finds chords two commands claim. See [docs/guide/keybindings.md](./docs/guide/keybindings.md).
- **Panes and panels.** A panel goes in the left, right or bottom region. The user can move it, resize it and detach it into its own window. In a narrow window the side panes are drawers over the page. See [docs/guide/panels.md](./docs/guide/panels.md).
- **Settings, context menus and deep links.** A module declares each. The frame draws the settings page and the menus and routes the links.
- **Touch.** Holding a finger still for half a second opens the context menu that a right-click does. Your `@contextmenu` handler needs no change, but it must call `preventDefault()`: that is how the frame knows the press is taken. Give the row the class `touch-menu`, from `@osdlc/ui`, so that Safari does not select its text. A press in a field or an editor stays the browser's.
- **Chrome.** A title bar, document tabs, a status strip, notifications, a help page and a shortcut sheet.
- **Capture.** `ShellCapture` is a dialog with `DsCaptureBar` from `@osdlc/ui`. A module supplies the component that reads the sentence. See [docs/guide/shell-capture.md](./docs/guide/shell-capture.md).

## Host settings

The frame reads `appConfig.shell`:

| Key                | What it does                                                                |
| ------------------ | --------------------------------------------------------------------------- |
| `storagePrefix`    | The prefix of every `localStorage` key. The default is `frame`.             |
| `experienceStrip`  | Shows the strip of modules. `true` or a level.                              |
| `homeExperience`   | The one module a single-module app is about.                                |
| `hiddenSettings`   | Settings section ids to leave out.                                          |
| `chrome`           | The shape of the five regions.                                              |
| `overlayTitlebar`  | `true` when your Tauri window draws a macOS overlay title bar.              |

An app that stored layouts under another prefix sets `storagePrefix` to it, and the saved layouts load as before.

## Security

app-frame has no server. It does no origin, `Host` or path checks itself. All of that comes from the host's server, such as the `web-access` crate. Before shipping, a host locks down these items.

- **Server guard.** Put every route behind a `Host` allowlist, an `Origin` check and token auth. The `web-access` guard does these.
- **Per-route policy.** Add a route policy such as `host_policy_layer`. `can()`, `requires` and the route middleware only gate the UI. `window-scope.global.ts` lets a gated page load while access is still unknown, and does not check again when it arrives. Access stays unknown when its load fails.
- **Read routes.** A `read` grant can call any `GET` unless your policy refuses it. The status route must return no share-link tokens: use `status.without_tokens()` or an empty `shareUrls`. Hiding links in the UI is not access control. Check `/api/web-access/interfaces`, which lists local IP addresses. Check `status.error`, which can name token file paths and survives `without_tokens()`. A status without tokens still names the listen setting, the port and each address of the host.
- **`/api/access`.** Derive it on the server from the guard's grant and context. Grant `terminal` only to an `admin` link or the host computer itself. Grant `manageSharing` to no link: whoever holds it can turn admin access on and read the admin link, so a `full` link that has it can run commands on the host. The desktop app has it without this route.
- **Tauri commands.** `web_access_status`, `web_access_set`, `web_access_rotate_token` and the five pairing commands return or change credentials. Give them no HTTP route. By default Tauri lets every local window call the app's commands. Restrict them to the windows that show Settings, with an app manifest and capabilities. `shell-windows.json` does not do this. Do not name a share address under a capability's `remote.urls`.
- **Content security policy.** Set one. A script in a `main`, `focus-*` or `surface-*` window can create webviews and call whatever commands that window may call.
- **Untrusted params.** `restore(params)` gets values straight from the `view.state` URL parameter in a browser. Deep-link params are decoded text from whoever wrote the link, and may contain `/` or `..`. Validate both before using them as paths or ids. Ask before a destructive action.
- **Token in the address.** Take the token out of the URL before the app loads, as the `web-access` landing page does. Switching a sub-function or a scope item carries the rest of the query, token included, into the new address, in any window.
- **Plain HTTP.** Traffic is not encrypted. Use a trusted network, a VPN or TLS. Keep admin access off unless you need it.

## Exports

A layer has no `exports` map. Import by path. Nuxt also auto-imports the composables and utils inside your app.

| Path                  | Holds                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `src/registry.ts`     | `defineModule`, `registerModule`, `can`, `useContextKeys`, `useWindowCommands` and the manifest types |
| `src/index.ts`        | A Nuxt-free entry with the pure helpers: deep links, job cards, routes, scope items, stage trees, `withQuery` and `zodFields` |
| `app/composables/`    | The registries and window state, one file per concern, such as `useContributions`, `useKeybindings`, `useSettings`, `useShellWindow` and `usePaneRegistry` |
| `app/utils/`          | Pure helpers, such as `keybinding`, `when`, `access`, `tabList` and `storagePrefix`        |
| `app/components/`     | `Shell*`, `Pane*`, `Stage*`, `Scope*` and `Settings*` components and `HelpSurface`         |
| `nuxt.config.ts`      | The layer config                                                                           |
| `capabilities/`       | `shell-windows.json`, the Tauri capability that lets the frame open windows                |

To let detached windows work in a Tauri app, copy `capabilities/shell-windows.json` into the app's `src-tauri/capabilities/` and copy it again when you upgrade. Without it a detached window has no permissions.

The web access settings (`WebAccessSettings`, `PairedDevices`, `ShareLinkList` and `app/utils/web-access.ts`) let a person share the app over the network. They are experimental, like everything else. The frame's side had a security review in December 2026; your server and Tauri setup are yours to review. Read [SECURITY.md](./SECURITY.md) and the [Security](#security) section above before you use them. To let a person pair devices, see [Pairing devices](./docs/guide/pairing-devices.md).

## Stability

This is a first release, and every public export is experimental. Each exported name in a `.ts` file carries `@experimental` in its doc comment, and each Vue file carries it in its first comment. A test checks both. A minor release in 0.x may break an experimental export, and the CHANGELOG lists it. The registry core is the likeliest to be promoted first: `defineModule`, `registerModule`, `ModuleManifest`, `can`, `useContextKeys` and `useWindowCommands`.

## Alternatives

Checked on 2026-12-21.

| Package                             | What it is                                | Why it is not enough here                                    |
| ----------------------------------- | ----------------------------------------- | ------------------------------------------------------------ |
| Nuxt UI dashboard templates         | Starter layouts for a dashboard           | A starting point to copy, with no module registry            |
| `UCommandPalette` (Nuxt UI)         | A command palette component               | One part of the frame, with no registry behind it            |
| `dockview`                          | Dockable panels                           | Panels only, and no commands, settings or deep links         |
| `tinykeys`, VueUse `useMagicKeys`   | Keyboard shortcut binding                 | No `when` clauses, and no link to commands or the palette    |

None of them is a Nuxt layer with a module registry, panes, commands with `when` clauses, detachable panels and a settings and deep-link registry together.

## Decisions

The notes in [decisions/](./decisions/) say why the package has this shape.

## Licence

`MIT OR Apache-2.0`. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
