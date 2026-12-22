/**
 * The plugin environment: two ways in, one merged view out.
 *
 * A product either provides plugins for a subtree (`provideMarkdownPlugins`,
 * component-scoped) or registers them app-wide (`registerMarkdownPlugin`,
 * module-level). `useMarkdownPlugins` is the merged, id-deduped view
 * `MdEditorPane` and `MdViewer` consume; on an id collision the injected
 * plugin wins.
 * `mdMergeComponents` / `mdMergeRenderOptions` / `mdEditorPlugins` project a
 * plugin list onto the engine contracts. `mdEditorPlugins` also lifts a
 * plugin's `commands` into a synthetic `EditorPlugin`, so the engine's ONE
 * command catalogue is the only command list the chrome ever reads.
 */

import type { EditorPlugin } from '@osdlc/markdown-editor'
import type { MarkdownRenderOptions } from '@osdlc/markdown-render'
import type { ComponentMap } from '@osdlc/markdown-render-vue'
import { type ComputedRef, computed, inject, type InjectionKey, provide, shallowRef } from 'vue'
import type { MarkdownPlugin } from '../utils/mdTypes'

const MdPluginsKey: InjectionKey<readonly MarkdownPlugin[]> = Symbol('markdown-ui:plugins')

/** App-wide registry. Replaced immutably so `useMarkdownPlugins` recomputes. */
const registered = shallowRef<readonly MarkdownPlugin[]>([])

/**
 * Provide plugins to this component's subtree. Call in setup.
 *
 * @experimental
 */
export function provideMarkdownPlugins(plugins: MarkdownPlugin[]): void {
  provide(MdPluginsKey, plugins)
}

/**
 * Register a plugin app-wide — a module-level, client-side registry, meant
 * for client Nuxt plugins. Re-registering an id replaces that entry. On the
 * server it's a no-op (the module outlives the request, so the registry must
 * not grow there). Returns an unregister; calling it twice is a no-op.
 *
 * @experimental
 */
export function registerMarkdownPlugin(plugin: MarkdownPlugin): () => void {
  if (import.meta.server) return () => {}
  registered.value = [...registered.value.filter((entry) => entry.id !== plugin.id), plugin]
  let active = true
  return () => {
    if (!active) return
    active = false
    registered.value = registered.value.filter((entry) => entry !== plugin)
  }
}

/**
 * The merged plugin view: injected then registered, deduped by id, first
 * occurrence winning — so an injected plugin shadows a registered one.
 * Contrast {@link mdMergePlugins}.
 *
 * @experimental
 */
export function useMarkdownPlugins(): ComputedRef<MarkdownPlugin[]> {
  const injected = inject(MdPluginsKey, null)
  return computed(() => {
    const seen = new Set<string>()
    const merged: MarkdownPlugin[] = []
    for (const plugin of [...(injected ?? []), ...registered.value]) {
      if (seen.has(plugin.id)) continue
      seen.add(plugin.id)
      merged.push(plugin)
    }
    return merged
  })
}

/**
 * Fold a component's own `plugins` prop into the environment's view, deduped
 * by id, last occurrence winning — the prop takes the colliding environment
 * entry's place. Opposite precedence to {@link useMarkdownPlugins}, which
 * keeps the first.
 *
 * Deduping is required. A plugin present in both lists otherwise reaches
 * `compilePlugins` twice, which throws on the repeated id.
 *
 * @experimental
 */
export function mdMergePlugins(
  environment: readonly MarkdownPlugin[],
  extra: readonly MarkdownPlugin[] = [],
): MarkdownPlugin[] {
  const byId = new Map<string, MarkdownPlugin>()
  for (const plugin of [...environment, ...extra]) byId.set(plugin.id, plugin)
  return [...byId.values()]
}

/**
 * Component overrides of a plugin list, merged in order — later wins.
 *
 * @experimental
 */
export function mdMergeComponents(plugins: readonly MarkdownPlugin[]): ComponentMap {
  const merged: ComponentMap = {}
  for (const plugin of plugins) Object.assign(merged, plugin.components)
  return merged
}

/**
 * Render options of a plugin list, shallow-merged in order — later wins,
 * mirroring {@link mdMergeComponents}. The consuming component's own
 * `renderOptions` prop is spread over this result, so the prop always wins.
 *
 * @experimental
 */
export function mdMergeRenderOptions(
  plugins: readonly MarkdownPlugin[],
): Partial<MarkdownRenderOptions> {
  const merged: Partial<MarkdownRenderOptions> = {}
  for (const plugin of plugins) Object.assign(merged, plugin.renderOptions)
  return merged
}

/**
 * Editor plugins of a plugin list, flattened in order. A plugin's `commands`
 * become one synthetic `EditorPlugin` with id `host.<plugin.id>`, placed after
 * that plugin's own `editor` entries, so they compile into the engine's
 * catalogue like any other — keymap (derived from `keybinding`), slash menu,
 * `runCommand`, and the palette projection all see them. An `editor` entry
 * that already uses the `host.<id>` id collides at compile time.
 *
 * @experimental
 */
export function mdEditorPlugins(plugins: readonly MarkdownPlugin[]): EditorPlugin[] {
  return plugins.flatMap((plugin) => {
    const editor = plugin.editor
      ? Array.isArray(plugin.editor)
        ? plugin.editor
        : [plugin.editor]
      : []
    return plugin.commands && plugin.commands.length > 0
      ? [...editor, { id: `host.${plugin.id}`, commands: plugin.commands }]
      : editor
  })
}
