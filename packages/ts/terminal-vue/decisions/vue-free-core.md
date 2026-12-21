# A Vue-free core, with the view and module as layers

## Decision

`@osdlc/terminal-vue/core` imports no Vue: the frame codec, the transports, the client, the xterm
view, the theme, the keyboard policy and the settings store. `./module` is the Vue-free half of the
terminal as a host-frame module. `./view` is the one entry that holds a component, `<TerminalView>`.
A test reads the source of `core` and fails on a Vue import.

## Why

A host can use the session client with a different component framework, or none (a script that
drives a session, a test). The Vue component is a thin wrapper over the client and the view: it owns
the lifecycle and the theme, and nothing a non-Vue host would need.

## Consequences

- The package name keeps `-vue` because the component is the usual way in.
- The panel components that draw tabs and splits belong to the host application, which subscribes to
  the module's controller.
