/**
 * The full editor extension stack. One call compiles the plugin set and
 * wires the markdown language (with the Obsidian inline dialect), live-preview
 * decorations, completion, commands, theming, and click handling.
 */

import { autocompletion } from '@codemirror/autocomplete'
import { history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension, Prec } from '@codemirror/state'
import { EditorView, type KeyBinding, keymap } from '@codemirror/view'
import { vim } from '@replit/codemirror-vim'
import { DEFAULT_TAG_DIALECT } from '@osdlc/markdown-tags'
import { clickHandlers } from './clicks.ts'
import { structuralKeymap } from './commands.ts'
import { editorDefaultKeymap, keymapFromCommands } from './keys.ts'
import { mutableOptionsFacet, optionsCompartment } from './options.ts'
import { blockWidgetField, livePreviewPlugin } from './decorations.ts'
import { markdownSyntaxFor } from './markdown-extension.ts'
import { compilePlugins, type PluginPrecedence, pluginsFacet } from './plugin.ts'
import { BUILTIN_PLUGINS } from './plugins/index.ts'
import { slashCommand } from './plugins/slash.ts'
import { noteFindings } from './findings.ts'
import { noteFindKeymap, noteSearch } from './search.ts'
import {
  docBytesField,
  initialMode,
  lineSeparatorCompartment,
  modeCompartment,
  modeFacet,
  optionsFacet,
} from './state.ts'
import { markdownEditorTheme } from './theme.ts'
import type { MarkdownEditorOptions } from './types.ts'

/**
 * The compartment the vim extension lives in. Module-level for the same
 * reason as `modeCompartment`: one instance backs every editor, and
 * `useMarkdownEditor`'s watch reconfigures it without rebuilding.
 */
export const vimCompartment = new Compartment()

/** Wrap `ext` in the CodeMirror precedence `prec` names. */
function withPrec(prec: PluginPrecedence, ext: Extension): Extension {
  switch (prec) {
    case 'highest':
      return Prec.highest(ext)
    case 'high':
      return Prec.high(ext)
    case 'default':
      return Prec.default(ext)
    case 'low':
      return Prec.low(ext)
    case 'lowest':
      return Prec.lowest(ext)
  }
}

/**
 * Everything the editor needs, as a single extension list. Pass to
 * `EditorState.create({ extensions })` or a view's configuration.
 */
export function markdownEditorExtensions(opts: MarkdownEditorOptions): Extension[] {
  const compiled = compilePlugins([...BUILTIN_PLUGINS, ...(opts.plugins ?? [])], opts.omit)
  // Each plugin's chords derive from its command catalogue (so omitting a
  // plugin removes command and chord together) and merge with its explicit
  // keymap. Default-precedence plugin keys join the main keymap below; any
  // other precedence wraps the plugin's keymap, theme, and extensions together.
  const pluginKeys: KeyBinding[] = []
  const pluginExtensions: Extension[] = []
  for (const plugin of compiled.plugins) {
    const prec = plugin.prec ?? 'default'
    const keys = [...keymapFromCommands(plugin.commands ?? []), ...(plugin.keymap ?? [])]
    const ext: Extension[] = [plugin.theme ?? [], plugin.extensions ?? []]
    if (prec === 'default') {
      pluginKeys.push(...keys)
      pluginExtensions.push(ext)
    } else {
      if (keys.length) ext.push(keymap.of(keys))
      pluginExtensions.push(withPrec(prec, ext))
    }
  }
  return [
    optionsFacet.of(opts),
    pluginsFacet.of(compiled),
    modeCompartment.of(modeFacet.of(initialMode(opts))),
    optionsCompartment.of(
      mutableOptionsFacet.of({
        ...(opts.mermaidTheme !== undefined ? { mermaidTheme: opts.mermaidTheme } : {}),
        ...(opts.tableEditing !== undefined ? { tableEditing: opts.tableEditing } : {}),
        ...(opts.tableControls !== undefined ? { tableControls: opts.tableControls } : {}),
        ...(opts.tablePadding !== undefined ? { tablePadding: opts.tablePadding } : {}),
      }),
    ),
    docBytesField,
    // Always installed, even empty, so a later reconfigure has a slot to target.
    lineSeparatorCompartment.of(
      opts.lineSeparator ? EditorState.lineSeparator.of(opts.lineSeparator) : [],
    ),
    // With the separator set, CodeMirror splits inserted text on it alone, so
    // a pasted or dropped `\n` in a CRLF note (or `\r\n` in an LF one) would
    // land as a raw character inside one line. Rewrite every break first.
    EditorView.clipboardInputFilter.of((text, state) => text.replace(/\r\n?|\n/g, state.lineBreak)),
    // Ahead of every extension below that itself touches the shared
    // `keymap` facet — not just ahead of this file's own trailing
    // `keymap.of([...])` call. CodeMirror wires the facet's actual DOM
    // keydown handler in once, at the position of the FIRST extension
    // anywhere in the tree that uses it; `autocompletion()` below is one
    // (its Enter-accepts-completion binding), so a `vim()` placed only
    // ahead of THIS file's own keymap call still loses ties to it. Off by
    // default; a host opts in via `opts.vim`.
    vimCompartment.of(opts.vim ? [vim()] : []),
    history(),
    // `addKeymap: false`: Enter/Backspace come from `structuralKeymap` below,
    // where they sit behind the plugin-derived chords instead of above them.
    markdown({
      base: markdownLanguage,
      extensions: [markdownSyntaxFor(opts.tagDialect ?? DEFAULT_TAG_DIALECT), ...compiled.syntax],
      addKeymap: false,
    }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    autocompletion({
      override: [...compiled.completions],
      icons: false,
      optionClass: (completion) => (slashCommand(completion) ? 'markdown-slash-option' : ''),
      addToOptions: [
        {
          // Icon before the label, through the host's renderIcon; no element
          // when the host renders none — icon-less rows stay clean.
          render(completion, state) {
            const command = slashCommand(completion)
            if (!command?.icon) return null
            const renderIcon = state.facet(optionsFacet)?.renderIcon
            return renderIcon?.(command.icon) ?? null
          },
          position: 20,
        },
        {
          // Keybinding chord after the detail, verbatim app spelling.
          render(completion) {
            const command = slashCommand(completion)
            if (!command?.keybinding) return null
            const kbd = document.createElement('kbd')
            kbd.className = 'markdown-slash-kbd'
            kbd.textContent = command.keybinding
            return kbd
          },
          position: 90,
        },
      ],
    }),
    // `noteFindKeymap` sits immediately before `searchKeymap` because earlier
    // bindings win, and the two claim the same five chords. It is included only
    // when the host set `onFind`, which is what keeps a host that never asked
    // for a find bar on CodeMirror's stock search, unchanged.
    // Plugin keys first: a plugin's chords are omitted with the plugin, and
    // the compiled order (prec, then registration) decides ties. The
    // structural trio (Enter/Backspace/Tab markup editing) is tied to no
    // command, so it installs unconditionally after them.
    keymap.of([
      ...pluginKeys,
      ...structuralKeymap,
      ...editorDefaultKeymap,
      ...historyKeymap,
      ...(opts.onFind ? noteFindKeymap : []),
      ...searchKeymap,
    ]),
    EditorView.lineWrapping,
    markdownEditorTheme,
    ...pluginExtensions,
    clickHandlers,
    livePreviewPlugin,
    blockWidgetField,
    // Costs nothing until a query is set: no query, `Decoration.none`.
    noteSearch,
    // Same deal: no pushed findings, `Decoration.none` and no work per edit.
    noteFindings,
    ...(opts.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
  ]
}
