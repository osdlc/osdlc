// Client-only boot plugin: registers the two shell-owned palette commands.
// A plugin runs once per app session; a component's setup() can re-run across
// a layout remount and would double-push.
//
// Id is PINNED — "shell.commandPalette" — the desktop host's native View menu
// hardcodes this string. The menu bridge looks the id up at click time, so
// only the string matters, not registration order.
//
// ⌘K is dispatched by useKeybindings like any other keybinding, keeping a
// single keydown listener.
//
// WHAT it opens is the arbiter's call, not this file's: `toggle()` opens the
// capture bar where the route's module contributes `shell:capture`, and the
// palette everywhere else. The native menu item
// needs no change and gets whichever mode the arbiter picks, which is the
// whole point — one key, one surface, two modes.
export default defineNuxtPlugin(() => {
  const platform = usePlatform()
  const capture = useCapture()

  platform.commands.push({
    id: 'shell.commandPalette',
    title: 'View: Command Palette',
    keybinding: 'mod+k',
    run: () => capture.toggle(),
  })

  // Commands from a product that DOES contribute capture, for someone who
  // wants them without deleting what they have typed. The other way is a
  // leading `>`, which the bar reads itself; this one is a chord, so it also
  // works before anything has been typed.
  //
  // Not a toggle: the chord names one mode and always lands there. Chosen from
  // the palette itself, it is like any other chosen command: the palette's own
  // close after a select closes the surface (`switchToCommands`). An open surface
  // SWITCHES rather than reopens — `open()` would reset the text this chord
  // exists to preserve. `ShellCapture` also answers the chord inside its
  // surface, and with focus outside a text control the dispatcher runs this
  // command on the same press (it skips an already-handled key only in a text
  // control).
  platform.commands.push({
    id: 'shell.commandPaletteCommands',
    title: 'View: Command Palette (commands)',
    keybinding: 'mod+shift+p',
    run: () => {
      if (capture.state.open) capture.switchToCommands()
      else capture.open({ mode: 'commands' })
    },
  })
})
