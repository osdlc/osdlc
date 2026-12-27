# @osdlc/app-frame-terminal

A Nuxt layer that puts a terminal in the frame of a desktop-style app. It mounts [`@osdlc/terminal-vue`](https://github.com/osdlc/osdlc/tree/main/packages/ts/terminal-vue) in [`@osdlc/app-frame`](https://github.com/osdlc/osdlc/tree/main/packages/ts/app-frame).

Use it when your app extends `@osdlc/app-frame` and you want an integrated terminal panel. Do not use it to draw a terminal on its own page. Use `<TerminalView>` from `@osdlc/terminal-vue/view` for that.

## Install

```sh
npm install @osdlc/app-frame-terminal
```

The package is a Nuxt layer and ships Vue and TypeScript source. Nuxt compiles it in your app. It needs these peer dependencies:

| Peer       | Range     |
| ---------- | --------- |
| `nuxt`     | `^4.7.1`  |
| `@nuxt/ui` | `^4.13.3` |
| `vue`      | `^3.5.2`  |

It depends on `@osdlc/app-frame` and `@osdlc/terminal-vue`. The PTY host is a separate program: the [`terminal-host`](https://github.com/osdlc/osdlc/tree/main/packages/rust/terminal-host) crate.

## Quick start

Extend both layers in `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  extends: ['@osdlc/app-frame', '@osdlc/app-frame-terminal'],
})
```

The layer gives your frame:

- The terminal frame module, in `app/plugins/terminal.client.ts`. It picks the host transport and registers the commands, context keys, detach, tab source and settings with the frame.
- The panel (`TerminalPanel` and `TerminalLayoutNode`) and its settings section (`TerminalSettings`).
- `--terminal-*` mapped onto the `--ds-*` tokens of `@osdlc/ui`, in `app/assets/terminal-theme.css`. The terminal follows the app theme. The background is `--ds-bg-stage`, the text is `--ds-text-primary` and the cursor is `--ds-accent`.
- The `terminal` Tauri capability in `capabilities/terminal.json`.

A host that does not extend the frame imports the mapping itself, `@osdlc/app-frame-terminal/app/assets/terminal-theme.css`, with `@osdlc/terminal-vue/style.css`. It then uses `<TerminalView>` from `@osdlc/terminal-vue/view`.

The Vue-free half of the terminal is in `@osdlc/terminal-vue/core` and `@osdlc/terminal-vue/module`. Change the terminal itself in `@osdlc/terminal-vue`.

## When a shell exits

The `closeOnExit` setting says what its pane does:

| Setting | A shell that exits with code 0 | Any other end |
|---|---|---|
| `onCleanExit` (default) | The pane closes. | The pane stays and says how the shell ended. |
| `always` | The pane closes. | The pane closes. |
| `never` | The pane stays and says so. | The pane stays and says so. |

A pane that closes goes the way Kill sends it: its neighbour takes the space, a tab with no pane left
goes on the reopen stack, and the host forgets the session. The setting is in the Terminal section of
Settings.

## Detach and dock

The panel is a detachable frame . Two instances can leave the main
window: the whole panel (`view.terminal.panel.main`) and one tab (`view.terminal.panel.<tabId>`, the
"move tab" button or `terminal.detachTab`). The state is the layout only
(`@osdlc/terminal-vue/module`'s detach code); a session is never in it, so the shell stays in the
host and the new window attaches to the same id. The new window reports `detached` only once its
sessions are attached, and only then does the source stop drawing them (after 3 s it reports anyway,
so a stuck attach shows an empty or late terminal in the new window; the shells stay in the host).
The button and `terminal.detachTab` share one check: neither is offered in a detached window, and
moving the last tab still drawn moves the whole panel, so no empty panel is left behind.

`terminal.detachedClose` says what closing a detached window (not the dock button) does:

| Setting | Frame policy | Then |
|---|---|---|
| `redock` (default) | `dock` | The layout returns to the main window. |
| `background` | `close` | The main window's panel drops what the window held. The sessions keep running and are listed under "Background" in the panel, to reattach. |
| `kill` | `close` | The main window's panel drops what the window held, and the module ends those sessions. |

While the whole panel is out, a terminal opened in the main window (`Terminal: New Terminal`, the
service) is drawn nowhere; when the panel docks or its window closes, the main window's panel keeps
it, after the returning tabs.

The close policy runs in the main window, so `background` and `kill` apply only while it is open
(a detached window outlives the main window; closing it then leaves its sessions running). The
setting is read once per close. If the window died before it could serialize its layout, `kill`
has no session ids: it logs a warning and ends nothing.

**Multi-attach.** A session can be drawn in two windows. The attachment with the latest focus or
input owns the PTY size. Another attachment draws at that size from the `Resized` frame, and
the host sends one to a non-owner that reports a different size. A view that took focus or typed
after following another attachment refits first, so the host applies its own element's size. A
follower never reports the size it was told, only its own fitted size; when the owner leaves, the
host applies the next owner's reported size and tells it, so it leaves the old owner's size without
a focus.

**Web access.** The Nuxt plugin (`app/plugins/terminal.client.ts`) picks the transport in order:
Tauri IPC; `window.__TERMINAL_DEV` (the loopback dev server, honoured only for a loopback URL);
otherwise, when the frame's `can('terminal')` holds, `connectBrowserTransport` for
`window.location.origin`. The module declares `requiresPermissions: ['terminal']` and stamps the
same permission on its commands, settings section and context-menu rows, so a viewer without it sees
no panel, commands or settings. `terminal` is granted by an admin web link or, with a `--token`, to
a Full grant on loopback; a Full link from the LAN does not get it. Detaching a tab opens a
same-origin popup that shares the cookie and attaches through the same transport. Stories that register the module
grant the permission with `provideAccess`.

**Tauri.** The `terminal:default` capability covers `main`, `focus-*` and `surface-*`
(`capabilities/terminal.json` in this package; copy it into your app's
`src-tauri/capabilities/`), which includes the detached windows'
labels. The browser path is tested end to end; the desktop windows are not run in CI.

## Keyboard

While a terminal has focus, a chord goes to the app only when its command is in the skip-shell set
(the palette, pane toggles, settings, the frame's peer-tab commands and every `terminal.*` command);
every other chord goes to the shell. The peer-tab commands act on the terminal tabs drawn in this
window, as they do for the frame's other tabs: next and previous, move left and right, close (kills the
tab's shells) and reopen (a new shell in the closed tab's last directory, with its title; the last
20 closed tabs, for this session). The module registers the tabs as a frame tab source while the
host passes `tabSource`. The strip also takes a close button, a middle click to close, drag to
reorder and a tab menu (close, close others, move left and right). The `commandsToSkipShell` setting
adds ids to the set or, with a `-` prefix, removes them (`terminal.*` matches a prefix);
`sendKeybindingsToShell` narrows the set to the palette. `shell.closeTab` is in the default set on
macOS only: Cmd+W closes the tab, but on Linux and Windows Ctrl+W reaches the shell (delete word).
Add `shell.closeTab` to `commandsToSkipShell` there to give it to the app.

`mod` is Cmd on macOS and Ctrl elsewhere, where Ctrl chords are the shell's readline keys. So the
defaults differ by platform: the splits follow iTerm2, Ghostty and Warp on macOS, and the rest
follow VS Code:

| Command | macOS | Linux, Windows |
|---|---|---|
| `terminal.toggle` | `` ctrl+` `` | `` ctrl+` `` |
| `terminal.split` (right) | `cmd+d`, `cmd+\` | `ctrl+shift+5` |
| `terminal.splitDown` | `cmd+shift+d`, `cmd+shift+\` | no chord: `ctrl+d` is the shell's end of input |
| `terminal.clear` | `cmd+k` | no chord: `ctrl+k` stays the shell's kill-line |
| `terminal.find` | `cmd+f` | `ctrl+f`, as in VS Code |
| copy, paste | `cmd+c`, `cmd+v` (the browser's own) | `ctrl+shift+c`, `ctrl+shift+v` |

`ctrl+shift+c` is always consumed on Linux and Windows: it copies when text is selected and does
nothing otherwise, because xterm would send it as `\x03`, an interrupt.

A focused terminal also follows the shortcuts a person changes in Settings ▸ Keyboard shortcuts: a
new one works there at once, and the one it replaced goes to the shell.

`ctrl+f` on Linux and Windows takes the shell's forward-char from a focused terminal, because
`terminal.*` is in the default skip set. To give it back, add `-terminal.find` to
`commandsToSkipShell`.

## Harness

Storybook (`pnpm run storybook`, port 14746) has `terminal/Module` (`InFrame`, `InFrameDesktop`) and
`terminal/Detach` (`Main`, `Detached`). The specs in `tests-stories/` run on host Chromium against
the static build (`pnpm run storybook:build` first) and are not run in CI, which has no
browser: `module.e2e.ts` (the module in the frame's registry and panel region) and
`tabParity.e2e.ts` (move, close and reopen terminal tabs; with `TAB_PARITY_SHOTS=1` it writes
`docs/screenshots/tab-parity/`). `pnpm run storybook:e2e` runs both.

The specs start the `dev_server` example of the workspace's `terminal-host` crate. They build it
in `packages/rust` with `cargo build -p terminal-host --features http --example dev_server`. To run it by hand, use
`pnpm run dev-server`. It binds `127.0.0.1` on a free port, prints `{"port":N,"token":"..."}` on
stdout and serves a real shell through the crate's own router, so the loopback-peer, local-`Host`,
local-`Origin` and token checks all apply. The one addition is CORS for local origins, because the
page is served from another local port. It exits when its stdin closes.

## Licence

`MIT OR Apache-2.0`. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
