<script setup lang="ts">
// @experimental
/**
 * The manual — one implementation, mounted by both surface containers.
 *
 * Assembled entirely from `contributes.docs`: this component names no page and
 * no module, so a product's manual is exactly the chapters its `extends` list
 * happens to bring in. A product with no documenting experiences shows the
 * empty state and nothing is broken.
 *
 * # `?doc=` is the address, and the container owns it
 *
 * Which page is open travels as a query param — `?doc=agent-pants/vault-layout`
 * — for the reason `?section=` does in Settings: in a window it belongs in the
 * address bar, and in a modal it cannot be, so the surface takes it as a prop
 * and never learns which container it is in.
 *
 * # Wikilinks resolve between doc pages
 *
 * `provideNoteSource` is installed at COMPONENT level, not app level. The notes
 * experience installs its vault seam app-wide (`vueApp.provide`) so hover
 * previews mounted outside a page subtree can reach it; a component-level
 * provide here wins for this subtree only, so the manual resolves `[[…]]`
 * against the manual and leaves the vault's seam untouched everywhere else.
 *
 * A `[[Page Title]]` matches on title within the current chapter first, then
 * across all chapters; `[[module/id]]` addresses a page exactly. Anything
 * unmatched renders as a `missing` link rather than a dead one.
 */
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { MarkdownRender } from '@osdlc/markdown-render-vue'
import { provideNoteSource } from '@osdlc/markdown-render-vue'
import type { LinkResolution } from '@osdlc/markdown-render'
import {
  defineStaticSource,
  entriesFromTree,
  useNodeTree,
  type ScopeTarget,
  type TreeRow,
} from '@osdlc/node-tree-vue'
import '@osdlc/markdown-render/theme.css'
import '@osdlc/node-tree-vue/style.css'
import '@osdlc/markdown-ui/app/assets/css/reading.css'

const props = defineProps<{
  /** The surface's query. `doc` names the open page. */
  query?: Record<string, string>
}>()

const emit = defineEmits<{ (e: 'update:query', value: Record<string, string>): void }>()

const chapters = useDocChapters()

/**
 * `?doc=` addresses a PAGE, and optionally a place in it.
 *
 * `module/id#heading-slug` — the fragment names a heading, so a feature can
 * point at the paragraph that explains it rather than at a page the reader
 * then has to scan. Split here so the page lookup never sees the fragment; a
 * fragment naming a heading that does not exist still opens the page, because
 * a manual that got reorganised should leave a stale button unhelpful rather
 * than broken.
 */
const requestedAnchor = computed(() => {
  const at = (props.query?.doc ?? '').indexOf('#')
  return at === -1 ? null : (props.query?.doc ?? '').slice(at + 1) || null
})

const address = computed(() => {
  const raw = props.query?.doc
  const requested = raw?.split('#')[0]
  if (requested && findDoc(requested)) return requested
  const first = firstDoc()
  return first ? docAddress(first) : undefined
})

const current = computed(() => findDoc(address.value))

/** Sidebar rows: one branch per chapter, one leaf per page. */
const nodes = computed(() =>
  chapters.value.map((chapter) => ({
    key: `chapter:${chapter.from}`,
    label: chapter.title,
    children: chapter.pages.map((page) => ({
      key: docAddress(page),
      label: page.title,
    })),
  })),
)

/** The manual is one scope item, so the pane draws no section header. */
const MANUAL: ScopeTarget = { id: 'manual' }
const SCOPE = [MANUAL]

// Chapters keep registration order, so the source keeps input order.
const contents = defineStaticSource<ScopeTarget, null>('manual', entriesFromTree(nodes.value), {
  compare: 'input',
})
const tree = useNodeTree(contents, SCOPE, { transport: null })
const { rows } = tree

/**
 * Every chapter opens when it first appears. A tree starts collapsed, which
 * suits a file tree and not a table of contents: hidden pages cannot be
 * browsed, and the manual has no search. A reader may still fold a chapter;
 * a fold survives a later chapter list.
 */
const opened = new Set<string>()
watch(
  nodes,
  async (next, previous) => {
    if (previous) {
      contents.replace(entriesFromTree(next))
      await tree.refresh()
    }
    const fresh = next.map((node) => node.key).filter((key) => !opened.has(key))
    for (const key of fresh) opened.add(key)
    if (fresh.length) await tree.expandChain(MANUAL, fresh)
  },
  { immediate: true },
)

const selected = computed(() =>
  address.value ? { scopeId: MANUAL.id, address: address.value } : null,
)

const rowIcon = (row: TreeRow<ScopeTarget>): string | undefined =>
  row.node?.kind === 'container' ? 'i-lucide-book' : undefined

const source = ref('')
const loadError = ref<string | null>(null)
const loading = ref(false)
const outline = shallowRef<Array<{ depth: number; text: string; id: string }>>([])

/**
 * Load the open page. A monotonic token drops a slower earlier load that
 * arrives after a newer one — the same ordering guard `MarkdownRender` keeps
 * over its own renders, and needed here for the same reason: the sidebar is
 * clickable faster than a chunk loads.
 */
let loadToken = 0
watch(
  current,
  async (doc) => {
    const token = ++loadToken
    outline.value = []
    if (!doc) {
      source.value = ''
      loadError.value = null
      return
    }
    loading.value = true
    loadError.value = null
    try {
      const text = await doc.source()
      if (token !== loadToken) return
      source.value = text
    } catch (cause) {
      if (token !== loadToken) return
      source.value = ''
      loadError.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (token === loadToken) loading.value = false
    }
  },
  { immediate: true },
)

function open(target: string): void {
  emit('update:query', { ...props.query, doc: target })
}

/**
 * Land on the requested heading once it exists.
 *
 * Driven by `outline` rather than by the load finishing: the markdown renders
 * asynchronously, and scrolling before the headings are in the DOM silently
 * does nothing. Matching is on the outline's own slug first and on heading
 * text second, so a button may name either without knowing how the renderer
 * slugs a title.
 */
const article = ref<HTMLElement | null>(null)

watch([outline, requestedAnchor], async ([entries, anchor]) => {
  if (!anchor || entries.length === 0) return
  const want = anchor.toLowerCase()
  const hit =
    entries.find((e) => e.id.toLowerCase() === want) ??
    entries.find(
      (e) =>
        e.text
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') === want,
    )
  if (!hit) return
  await nextTick()
  const el = article.value?.querySelector(`#${CSS.escape(hit.id)}`)
  el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
})

/**
 * A code block that scrolls sideways must take keyboard focus, or a keyboard
 * reader cannot reach its overflow (axe `scrollable-region-focusable`). The
 * renderer leaves `pre` unfocusable, so the manual makes each one a named,
 * focusable region once the markdown is in the DOM.
 */
function focusableCodeBlocks(): void {
  for (const pre of article.value?.querySelectorAll('pre') ?? []) {
    pre.setAttribute('tabindex', '0')
    pre.setAttribute('role', 'region')
    pre.setAttribute('aria-label', 'Code')
  }
}

async function onRendered({ outline: o }: { outline: typeof outline.value }): Promise<void> {
  outline.value = o
  await nextTick()
  focusableCodeBlocks()
}

/** A page opens; a chapter folds or unfolds. */
function onActivate(row: TreeRow<ScopeTarget>): void {
  if (row.node?.kind === 'leaf') open(row.node.address)
  else void tree.toggle(row)
}

/**
 * The page a `[[target]]` names: an exact `module/id` address, else a title
 * match in the current chapter, else in any chapter.
 */
function docForTarget(target: string) {
  const exact = findDoc(target)
  if (exact) return exact
  const wanted = target.trim().toLowerCase()
  const chapterOf = current.value?.from
  const pages = chapters.value.flatMap((chapter) => chapter.pages)
  return (
    pages.find((page) => page.from === chapterOf && page.title.toLowerCase() === wanted) ??
    pages.find((page) => page.title.toLowerCase() === wanted)
  )
}

/**
 * The manual's own vault seam. `loadNote` serves `![[embeds]]` from the same
 * corpus, so a page may transclude a shared fragment rather than repeat it.
 */
provideNoteSource({
  resolveLink: (target: string): LinkResolution => {
    const found = docForTarget(target)
    return found
      ? { kind: 'note', path: docAddress(found), display: found.title }
      : { kind: 'missing', display: target }
  },
  loadNote: async (path: string) => {
    const doc = findDoc(path)
    if (!doc) return null
    return { body: await doc.source() }
  },
  assetUrl: () => null,
})

/**
 * A bare `[[target]]` takes the target page's title as its label; the renderer
 * otherwise shows the last path segment. Authored `[[target|alias]]` links and
 * code are left alone.
 *
 * The renderer ignores the resolver's `display` for the label (upstream
 * @osdlc/markdown-render), so this rewrite can go when it honours it.
 */
const titledSource = computed(() => {
  const literal = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/
  return source.value
    .split(literal)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/(?<!!)\[\[([^\]|#^\n]+)\]\]/g, (whole, target: string) => {
            const title = docForTarget(target)?.title
            return title && title !== target.trim() ? `[[${target}|${title}]]` : whole
          }),
    )
    .join('')
})
</script>

<template>
  <div class="flex h-full min-h-0">
    <nav
      class="min-h-0 w-60 shrink-0 border-r border-(--ds-border-subtle)"
      aria-label="Manual contents"
    >
      <NodeTreePane
        v-if="nodes.length"
        :rows="rows"
        :selected="selected"
        :row-icon="rowIcon"
        label="Manual contents"
        @toggle="tree.toggle"
        @activate="onActivate"
      />
    </nav>

    <main class="min-w-0 flex-1 overflow-y-auto">
      <DsEmptyState
        v-if="!current"
        icon="i-lucide-book"
        title="No manual installed"
        description="No experience in this product contributes documentation yet."
      />
      <article v-else ref="article" class="md-reading mx-auto max-w-3xl p-6">
        <header class="mb-4">
          <p class="m-0 text-xs font-medium text-(--ds-text-secondary)">
            {{ current.fromTitle }}
          </p>
          <h1 class="m-0 text-xl font-semibold text-(--ds-text-primary)">{{ current.title }}</h1>
          <p v-if="current.summary" class="m-0 mt-1 text-sm text-(--ds-text-secondary)">
            {{ current.summary }}
          </p>
        </header>

        <p v-if="loadError" class="m-0 text-sm text-(--ds-status-error-ink)">
          This page could not be loaded: {{ loadError }}
        </p>
        <div v-else-if="loading" class="text-sm text-(--ds-text-secondary)">Loading…</div>
        <ClientOnly v-else>
          <MarkdownRender
            :source="titledSource"
            :note-path="address"
            @link-click="({ resolution }) => resolution.path && open(resolution.path)"
            @rendered="onRendered"
          />
          <template #fallback>
            <pre class="m-0 overflow-x-auto font-mono text-xs">{{ source }}</pre>
          </template>
        </ClientOnly>
      </article>
    </main>
  </div>
</template>

<style scoped>
/*
 * A link in running text is told from its words by more than colour (WCAG
 * 1.4.1): the renderer's theme underlines only on hover. Tags are chips, not
 * text links, a missing wikilink keeps the theme's dotted underline, and the
 * contents tree is outside the article.
 */
article :deep(.markdown-render a:not(.tag, .wikilink-missing)) {
  text-decoration: underline;
}
</style>
