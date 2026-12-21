/**
 * The editor plugin contract. Built-ins and host plugins share it: each
 * contributes syntax, decoration handlers, commands, keys, completions,
 * clicks, and extensions under one id. {@link compilePlugins} merges a set
 * once per configuration and {@link pluginsFacet} carries the result.
 */

import type { CompletionSource } from '@codemirror/autocomplete'
import { type EditorState, type Extension, Facet } from '@codemirror/state'
import type { Decoration, EditorView, KeyBinding, WidgetType } from '@codemirror/view'
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common'
import type { MarkdownExtension } from '@lezer/markdown'
import type { EditorCommand } from './commands/catalogue.ts'
import type { EditorMode, MarkdownEditorOptions } from './types.ts'

/**
 * A Lezer syntax node name, such as `'Wikilink'` or `'FencedCode'`.
 *
 * @experimental
 */
export type NodeName = string
/**
 * Where a plugin sits among the others: `'highest'` runs first, `'lowest'` last.
 *
 * @experimental
 */
export type PluginPrecedence = 'highest' | 'high' | 'default' | 'low' | 'lowest'

/**
 * What an inline handler can do at the node it was called for.
 *
 * @experimental
 */
export interface InlineContext {
  state: EditorState
  mode: EditorMode
  options: MarkdownEditorOptions | null
  /** True when this node's line(s) intersect a selection range — hides and widgets are suppressed. */
  active: boolean
  mark(from: number, to: number, className: string): void
  /** Line decoration on the line containing `pos`. */
  line(pos: number, className: string): void
  /**
   * Replace `[from, to)` with nothing. No-op in `'source'` mode or when `[from, to)` touches an active line.
   * A range spanning lines is hidden line by line; its line breaks stay.
   */
  hide(from: number, to: number): void
  /**
   * Inline replace widget over `[from, to)`; a zero-length range places a point widget (`side: 1`). Same suppression as `hide`.
   * A range spanning lines is dropped: an inline widget may not replace a line break.
   */
  widget(from: number, to: number, widget: WidgetType): void
  /** Claim a range so later handlers (other plugins, or the generic Link handler) skip it. */
  claim(from: number, to: number): void
  claimed(from: number, to: number): boolean
}

/**
 * What a block handler can do at the node it was called for.
 *
 * @experimental
 */
export interface BlockContext {
  state: EditorState
  mode: EditorMode
  options: MarkdownEditorOptions | null
  /** Place a block decoration (`Decoration.widget({ block: true, ... })`) at `pos`. No-op when the line containing `pos` is active. */
  place(pos: number, decoration: Decoration): void
}

/**
 * Return `false` to skip the node's children (Lezer `enter` semantics); anything else descends.
 *
 * @experimental
 */
export type InlineHandler = (node: SyntaxNodeRef, cx: InlineContext) => boolean | void
/**
 * Called for a block node the plugin registered for; return `false` to skip its children.
 *
 * @experimental
 */
export type BlockHandler = (node: SyntaxNodeRef, cx: BlockContext) => boolean | void

/**
 * A click rule: the element selector it applies to and what to do when it matches.
 *
 * @experimental
 */
export interface ClickHandler {
  /** CSS selector matched with `closest()` against the event target. */
  selector: string
  /** Return `true` when handled (the event is then prevented). `node` is the innermost syntax node at `pos`. */
  run(view: EditorView, pos: number, node: SyntaxNode, event: MouseEvent): boolean
}

/**
 * One unit of editor behaviour: syntax, decorations, commands, keys,
 * completions, click handlers and theme under one `id`. The built-in features
 * are plugins of this shape, and a host adds its own through
 * {@link defineEditorPlugin}.
 */
export interface EditorPlugin {
  /** `'core.callouts'`, `'host.bases'`. Duplicates throw at compile time. */
  id: string
  syntax?: MarkdownExtension
  inline?: Record<NodeName, InlineHandler>
  block?: Record<NodeName, BlockHandler>
  commands?: EditorCommand[]
  keymap?: KeyBinding[]
  completions?: CompletionSource[]
  clicks?: ClickHandler[]
  theme?: Extension
  extensions?: Extension
  /** Order among plugins, and the CodeMirror precedence of the plugin's keymap, theme, and extensions. Default `'default'`. */
  prec?: PluginPrecedence
}

/** Identity that keeps the literal type of `plugin` for the caller. */
export function defineEditorPlugin<P extends EditorPlugin>(plugin: P): P {
  return plugin
}

/**
 * The merged view of a plugin set, built once by {@link compilePlugins}.
 *
 * @experimental
 */
export interface CompiledPlugins {
  /** After omit, ordered by `prec` (highest first) then registration order. */
  plugins: readonly EditorPlugin[]
  /** Handlers per node name, in plugin order. */
  inline: ReadonlyMap<NodeName, readonly InlineHandler[]>
  block: ReadonlyMap<NodeName, readonly BlockHandler[]>
  commands: readonly EditorCommand[]
  /**
   * The plugins' own `keymap` entries only; command-derived chords are not
   * included. `markdownEditorExtensions` does not read this field.
   */
  keymap: readonly KeyBinding[]
  completions: readonly CompletionSource[]
  clicks: readonly ClickHandler[]
  syntax: readonly MarkdownExtension[]
}

const PREC_RANK: Record<PluginPrecedence, number> = {
  highest: 0,
  high: 1,
  default: 2,
  low: 3,
  lowest: 4,
}

function append<T>(map: Map<NodeName, T[]>, name: NodeName, handler: T): void {
  const list = map.get(name)
  if (list) list.push(handler)
  else map.set(name, [handler])
}

/**
 * Merge a plugin set. `omit` drops plugins by id before anything else; a
 * repeated id among the rest throws an `Error` naming it. The sort is stable,
 * so registration order survives within a precedence rank.
 */
export function compilePlugins(
  plugins: readonly EditorPlugin[],
  omit: readonly string[] = [],
): CompiledPlugins {
  const omitted = new Set(omit)
  const seen = new Set<string>()
  const kept: EditorPlugin[] = []
  for (const plugin of plugins) {
    if (omitted.has(plugin.id)) continue
    if (seen.has(plugin.id)) throw new Error(`duplicate editor plugin id: ${plugin.id}`)
    seen.add(plugin.id)
    kept.push(plugin)
  }
  kept.sort((a, b) => PREC_RANK[a.prec ?? 'default'] - PREC_RANK[b.prec ?? 'default'])

  const inline = new Map<NodeName, InlineHandler[]>()
  const block = new Map<NodeName, BlockHandler[]>()
  const commands: EditorCommand[] = []
  const keymap: KeyBinding[] = []
  const completions: CompletionSource[] = []
  const clicks: ClickHandler[] = []
  const syntax: MarkdownExtension[] = []
  for (const plugin of kept) {
    if (plugin.inline) {
      for (const [name, handler] of Object.entries(plugin.inline)) append(inline, name, handler)
    }
    if (plugin.block) {
      for (const [name, handler] of Object.entries(plugin.block)) append(block, name, handler)
    }
    commands.push(...(plugin.commands ?? []))
    keymap.push(...(plugin.keymap ?? []))
    completions.push(...(plugin.completions ?? []))
    clicks.push(...(plugin.clicks ?? []))
    if (plugin.syntax) syntax.push(plugin.syntax)
  }
  return { plugins: kept, inline, block, commands, keymap, completions, clicks, syntax }
}

const EMPTY = compilePlugins([])

/** The compiled plugin set of a configuration; empty when none installed. */
export const pluginsFacet = Facet.define<CompiledPlugins, CompiledPlugins>({
  combine: (values) => values[0] ?? EMPTY,
})
