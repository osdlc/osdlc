<script setup lang="ts">
// @experimental
// `MdViewer` — the reading view: `<MarkdownRender>` under the layer's
// `.md-reading` prose chrome, with the plugin environment's component
// overrides merged in. SSR-safe: never touches `window`, mounts no editor.
import { computed } from 'vue'
import type { MarkdownRenderOptions, OutlineEntry } from '@osdlc/markdown-render'
import {
  MarkdownRender,
  type ComponentMap,
  type FoldTogglePayload,
  type HastNode,
  type WikilinkTarget,
} from '@osdlc/markdown-render-vue'
import {
  mdMergeComponents,
  mdMergePlugins,
  mdMergeRenderOptions,
  useMarkdownPlugins,
} from '../composables/useMarkdownPlugins'
import type { MarkdownPlugin } from '../utils/mdTypes'
import MdMermaidBlock from './MdMermaidBlock'

const props = defineProps<{
  /** Note body. Frontmatter is the caller's to strip. */
  body: string
  /** Path of this note, for relative link resolution and cycle detection. */
  notePath?: string
  /** Component overrides, merged over the plugins' maps and the built-ins. */
  components?: ComponentMap
  /** Pipeline options, forwarded to `<MarkdownRender :options>`. */
  renderOptions?: MarkdownRenderOptions
  /** Extra plugins, merged after the environment's (`useMarkdownPlugins`). */
  plugins?: MarkdownPlugin[]
  /** Fold chrome pass-through — see `MarkdownRender`'s props. */
  foldable?: boolean
  foldedHeadings?: ReadonlySet<string>
  foldedLists?: ReadonlySet<number>
  /**
   * Bump to re-run the pipeline over an unchanged body — the reading view's
   * redraw. Link resolution and asset URLs are read while the tree is built,
   * so a provider that has since indexed the target is invisible until the
   * build runs again.
   */
  redrawTick?: number
}>()

// Mirrors the `MarkdownRender` emits this layer consumes, names and
// payloads alike. `rendered` fires after the renderer's own `nextTick`, so
// the document is committed to the DOM when a listener runs; `link-hover`'s
// `null` payload means the pointer left the link.
const emit = defineEmits<{
  'link-click': [payload: { resolution: WikilinkTarget; event: MouseEvent }]
  'link-hover': [payload: { resolution: WikilinkTarget; el: HTMLElement } | null]
  'tag-click': [tag: string]
  'task-toggle': [payload: { line: number; checked: boolean }]
  'fold-toggle': [payload: FoldTogglePayload]
  rendered: [payload: { tree: HastNode; outline: OutlineEntry[] }]
}>()

const environment = useMarkdownPlugins()

const allPlugins = computed(() => mdMergePlugins(environment.value, props.plugins))

// Later wins: built-in mermaid < the plugins in `mdMergePlugins` order < the
// caller's own `components` map.
const mergedComponents = computed<ComponentMap>(() => ({
  'lang:mermaid': MdMermaidBlock,
  ...mdMergeComponents(allPlugins.value),
  ...(props.components ?? {}),
}))

// Same order for render options: plugins in registration order, the caller's
// own `renderOptions` prop over them. MdSurface routes through this component
// for both its viewer mounts, so the merge covers the surface too.
const baseOptions = computed(() => ({
  ...mdMergeRenderOptions(allPlugins.value),
  ...(props.renderOptions ?? {}),
}))

// The renderer re-runs its pipeline on a new `options` identity, so a
// `redrawTick` bump has to change that object and nothing else. Copying
// `baseOptions` keeps the merge off the redraw path; re-rendering rather than
// remounting (`:key`) leaves the previous tree on screen while the next builds.
const mergedOptions = computed(() => {
  void props.redrawTick
  return { ...baseOptions.value }
})
</script>

<template>
  <div class="md-reading">
    <MarkdownRender
      :source="body"
      :note-path="notePath"
      :components="mergedComponents"
      :options="mergedOptions"
      :foldable="foldable"
      :folded-headings="foldedHeadings"
      :folded-lists="foldedLists"
      @link-click="emit('link-click', $event)"
      @link-hover="emit('link-hover', $event)"
      @tag-click="emit('tag-click', $event)"
      @task-toggle="emit('task-toggle', $event)"
      @fold-toggle="emit('fold-toggle', $event)"
      @rendered="emit('rendered', $event)"
    />
  </div>
</template>
