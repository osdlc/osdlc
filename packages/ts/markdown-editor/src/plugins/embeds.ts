/**
 * Embeds `![[...]]`: image embeds hide inline and render an {@link ImageWidget}
 * block widget below the line; non-image transclusions render an inline
 * {@link TransclusionPillWidget} and — when the provider can load notes — a
 * {@link TransclusionBodyWidget} block with the target's rendered content.
 * Owns click-to-open on rendered embeds.
 */

import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import {
  embedAlt,
  embedSize,
  type LinkResolution,
  type LoadedNote,
  renderToHtmlSync,
  sliceEmbed,
} from '@osdlc/markdown-render'
import { type ClickHandler, defineEditorPlugin } from '../plugin.ts'
import { optionsFacet, redrawEffect } from '../state.ts'
import { isImageTarget, resolveTarget, splitTarget, wikilinkTarget } from '../tree.ts'
import { type AsyncHtml, AsyncHtmlCache, BoundedCache, blockReplacedAt } from './widget-support.ts'

/** Block widget rendered below a line containing an image embed. */
export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super()
  }

  override eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-image-embed'
    const img = document.createElement('img')
    img.src = this.src
    img.alt = this.alt
    img.draggable = false
    wrap.appendChild(img)
    return wrap
  }
}

/**
 * Render the images in a rendered fragment (a table cell, whose HTML comes
 * from the synchronous renderer):
 *
 * - `<markdown-embed data-embed-kind="image">` — what `![[img.png]]` and a
 *   relative `![alt](img.png)` become — turns into an `<img>` whose source
 *   is `resolve(target)`; with no source it becomes a missing-wikilink span.
 * - `<img>` elements with no `src` take `urls` in order. The sanitizer strips
 *   `data:`/`blob:` sources, so the caller passes the ones it read from the
 *   tree; when the counts differ (raw HTML `<img>`s mixed in) none is filled.
 */
export function hydrateImages(
  root: HTMLElement,
  urls: readonly string[],
  resolve: (target: string) => string | null,
): void {
  for (const embed of root.querySelectorAll('markdown-embed[data-embed-kind="image"]')) {
    const target = embed.getAttribute('data-embed-target') ?? ''
    const src = resolve(target)
    if (src) {
      const img = document.createElement('img')
      img.src = src
      const display = embed.getAttribute('data-embed-display') ?? undefined
      img.alt = embedAlt(target, display)
      const size = embedSize(display)
      if (size) {
        img.width = size.width
        if (size.height !== undefined) img.height = size.height
      }
      img.draggable = false
      embed.replaceWith(img)
    } else {
      const missing = document.createElement('span')
      missing.className = 'cm-wikilink cm-wikilink-missing'
      missing.textContent = target
      embed.replaceWith(missing)
    }
  }
  const bare = root.querySelectorAll('img:not([src])')
  if (bare.length !== urls.length) return
  bare.forEach((img, i) => {
    img.setAttribute('src', urls[i]!)
    img.setAttribute('draggable', 'false')
  })
}

/**
 * Inert inline pill for a non-image transclusion `![[note]]`: shows the
 * resolved title with an open affordance. It is the loading state and the
 * fallback UI for the expanded body a {@link TransclusionBodyWidget} renders
 * below the line when the provider supports `loadNote`.
 */
export class TransclusionPillWidget extends WidgetType {
  constructor(
    readonly resolution: LinkResolution,
    readonly onOpen: ((r: LinkResolution, newTab: boolean) => void) | undefined,
  ) {
    super()
  }

  override eq(other: TransclusionPillWidget): boolean {
    return (
      other.resolution.kind === this.resolution.kind &&
      other.resolution.path === this.resolution.path &&
      other.resolution.display === this.resolution.display &&
      // The mounted pill opens its own resolution, so the fragment counts too.
      other.resolution.heading === this.resolution.heading &&
      other.resolution.blockId === this.resolution.blockId
    )
  }

  override toDOM(): HTMLElement {
    const pill = document.createElement('span')
    pill.className = `cm-transclusion-pill${this.resolution.kind === 'missing' ? ' cm-transclusion-missing' : ''}`
    const title = document.createElement('span')
    title.className = 'cm-transclusion-title'
    title.textContent = this.resolution.display
    pill.appendChild(title)
    const open = document.createElement('span')
    open.className = 'cm-transclusion-open'
    open.textContent = '↗'
    open.setAttribute('role', 'button')
    open.setAttribute('aria-label', `Open ${this.resolution.display}`)
    pill.appendChild(open)
    if (this.onOpen && this.resolution.kind !== 'missing') {
      const handler = (event: MouseEvent) => {
        event.preventDefault()
        // `onOpen` is re-read at click time; the optional call narrows it.
        this.onOpen?.(this.resolution, event.metaKey || event.ctrlKey)
      }
      pill.addEventListener('mousedown', (event) => event.preventDefault())
      pill.addEventListener('click', handler)
    }
    return pill
  }

  override ignoreEvent(): boolean {
    return true
  }
}

/** Fragment of an embed target, from {@link splitTarget}. */
export interface EmbedFragment {
  heading?: string
  blockId?: string
}

/**
 * Rendered transclusion bodies, keyed per note+fragment and shared by every
 * editor in the module (same-note embeds across panes render once).
 * Exported for test isolation (`clear`).
 */
export const transclusionCache = new AsyncHtmlCache(64)

/**
 * What the last `loadNote` said the note IS, keyed by note path — the fold
 * header's badge and nothing else.
 *
 * Separate from {@link transclusionCache} because that one caches HTML per
 * note+fragment, while a kind belongs to the note: three embeds of different
 * headings of one note share one badge. Filled by the body render, read by
 * `toDOM` on the pass after it settles.
 */
export const transclusionMeta = new BoundedCache<{ kind?: string; icon?: string }>(64)

function transclusionKey(path: string, fragment: EmbedFragment): string {
  return `${path}#${fragment.heading ?? ''}^${fragment.blockId ?? ''}`
}

/**
 * Block widget below a line containing a non-image embed `![[Note]]` /
 * `![[Note#Heading]]` / `![[Note#^block]]`: the target content, loaded via
 * the provider's `loadNote`, sliced to the fragment, and rendered to HTML.
 * Depth 1 only: `renderToHtmlSync` emits nested `![[..]]` as inert
 * `<markdown-embed>` placeholders, never recursive content. While loading
 * (or when the note/fragment is missing) the container stays empty — the
 * inline pill above is the loading and fallback affordance.
 *
 * A settled embed opens under a fold header: a toggle, and a badge naming
 * what the loaded note said it is. Folding hides the body and nothing else —
 * the pill above and the document text are untouched, because a fold is a
 * class on this widget's own DOM, never an edit. The state is per widget
 * instance, matching every other CodeMirror widget: a rebuild that replaces
 * the DOM starts expanded.
 */
export class TransclusionBodyWidget extends WidgetType {
  readonly key: string
  /** Cache entry at construction; `eq` compares it so a settled render swaps the DOM. */
  readonly #entry: AsyncHtml | undefined

  constructor(
    readonly path: string,
    readonly fragment: EmbedFragment,
    readonly load: (path: string) => Promise<LoadedNote | null>,
  ) {
    super()
    this.key = transclusionKey(path, fragment)
    this.#entry = transclusionCache.peek(this.key)
  }

  override eq(other: TransclusionBodyWidget): boolean {
    // A stale entry compares unequal so the rebuild re-calls toDOM — the
    // sight that makes the cache kick its refresh render.
    return (
      other.key === this.key &&
      other.#entry === this.#entry &&
      !(this.#entry && this.#entry.status !== 'pending' && this.#entry.stale)
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    const entry = transclusionCache.get(this.key, view, () => this.#render())
    if (entry.status !== 'ready') {
      wrap.className =
        entry.status === 'pending' ? 'cm-transclusion-loading' : 'cm-transclusion-fallback'
      return wrap
    }
    wrap.className = 'cm-transclusion-embed'
    wrap.appendChild(this.#header(wrap, view))
    const body = document.createElement('div')
    // `markdown-render` on the body, same styling-scope reasoning as the table widget — see the note in `tables.ts`.
    body.className = 'cm-transclusion-body markdown-render'
    // Sanitized upstream: renderToHtmlSync output is already safe HTML.
    // Trimmed at the injection site — see the note in `tables.ts`.
    body.innerHTML = entry.html.trim()
    wrap.appendChild(body)
    return wrap
  }

  /** The fold row: the toggle, and the kind badge when the note carried one. */
  #header(wrap: HTMLElement, view: EditorView): HTMLElement {
    const header = document.createElement('div')
    header.className = 'cm-transclusion-header'

    const label = this.path.split('/').pop() ?? this.path
    const fold = document.createElement('span')
    fold.className = 'cm-transclusion-fold'
    fold.setAttribute('role', 'button')
    fold.setAttribute('tabindex', '0')
    const setExpanded = (expanded: boolean) => {
      wrap.classList.toggle('cm-transclusion-collapsed', !expanded)
      fold.setAttribute('aria-expanded', String(expanded))
      fold.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${label}`)
      fold.textContent = expanded ? '▾' : '▸'
    }
    setExpanded(true)
    // `mousedown` is where CodeMirror would move the selection into the
    // widget; the toggle runs on the click that follows.
    fold.addEventListener('mousedown', (event) => event.preventDefault())
    fold.addEventListener('click', (event) => {
      event.preventDefault()
      setExpanded(wrap.classList.contains('cm-transclusion-collapsed'))
    })
    header.appendChild(fold)

    const meta = transclusionMeta.get(this.path)
    if (meta?.kind) {
      const badge = document.createElement('span')
      badge.className = 'cm-transclusion-kind'
      const icon = meta.icon ? view.state.facet(optionsFacet)?.renderIcon?.(meta.icon) : null
      if (icon) badge.appendChild(icon)
      const text = document.createElement('span')
      text.textContent = meta.kind
      badge.appendChild(text)
      header.appendChild(badge)
    }
    return header
  }

  async #render(): Promise<string> {
    // LoadedNote.body arrives frontmatter-split from the host.
    const note = await this.load(this.path)
    if (!note) throw new Error(`transclusion source missing: ${this.path}`)
    // Before the slice can throw: a fragment miss still leaves the badge
    // facts current for the other embeds of this note.
    transclusionMeta.set(this.path, {
      ...(note.kind ? { kind: note.kind } : {}),
      ...(note.icon ? { icon: note.icon } : {}),
    })
    const sliced = sliceEmbed(note.body, this.fragment)
    if (sliced == null) throw new Error(`transclusion fragment missing: ${this.key}`)
    return renderToHtmlSync(sliced)
  }

  override ignoreEvent(): boolean {
    return true
  }
}

const openEmbed: ClickHandler = {
  selector: '.cm-wikilink',
  run(view, _pos, node, event) {
    let n: SyntaxNode | null = node
    for (; n; n = n.parent) {
      if (n.name !== 'Embed') continue
      const options = view.state.facet(optionsFacet)
      if (!options?.onOpenLink) return false
      const target = wikilinkTarget(view.state, n)
      if (!target) return false
      const resolution = resolveTarget(options, target)
      // Missing embeds fall through so the click still places the cursor.
      if (resolution.kind === 'missing') return false
      options.onOpenLink(resolution, event.metaKey || event.ctrlKey)
      return true
    }
    return false
  },
}

export const embedsPlugin = defineEditorPlugin({
  id: 'core.embeds',
  inline: {
    Embed: (ref, cx) => {
      const target = wikilinkTarget(cx.state, ref.node)
      if (!target) return false
      const rendering = cx.mode === 'live' && !cx.active
      if (isImageTarget(target)) {
        const src = cx.options ? cx.options.provider.assetUrl(target, cx.options.notePath) : null
        if (src && rendering) {
          // The image itself renders as a block widget below the line
          // (see the block handler); the inline source is hidden.
          cx.hide(ref.from, ref.to)
        } else if (!src) {
          cx.mark(ref.from, ref.to, 'cm-wikilink cm-wikilink-missing')
        } else {
          cx.mark(ref.from, ref.to, 'cm-wikilink cm-wikilink-resolved')
        }
        return false
      }
      const resolution = resolveTarget(cx.options, target)
      if (rendering) {
        cx.widget(ref.from, ref.to, new TransclusionPillWidget(resolution, cx.options?.onOpenLink))
      } else {
        cx.mark(
          ref.from,
          ref.to,
          resolution.kind === 'missing'
            ? 'cm-wikilink cm-wikilink-missing'
            : 'cm-wikilink cm-wikilink-resolved',
        )
      }
      return false
    },
  },
  block: {
    Embed: (ref, cx) => {
      // A rendered table draws its cells' embeds; a block widget would repeat them.
      if (blockReplacedAt(cx.state, ref.from, ref.to)) return false
      const target = wikilinkTarget(cx.state, ref.node)
      if (!target) return false
      const lineEnd = cx.state.doc.lineAt(ref.from).to
      if (isImageTarget(target)) {
        const src = cx.options ? cx.options.provider.assetUrl(target, cx.options.notePath) : null
        if (src) {
          cx.place(
            lineEnd,
            Decoration.widget({
              widget: new ImageWidget(src, target),
              side: 1,
              block: true,
              obsKind: 'block-widget',
            }),
          )
        }
        return false
      }
      // Transclusion expansion: only with a note-loading provider and a
      // resolved target; otherwise the inline pill stays the whole story.
      const provider = cx.options?.provider
      const loadNote = provider?.loadNote
      if (!provider || !loadNote) return false
      const resolution = resolveTarget(cx.options, target)
      if (resolution.kind !== 'note' || resolution.path === undefined) return false
      // `base` dropped, the rest passed through as-is: `splitTarget` already
      // omits the fragment key it has no value for, and destructuring the two
      // into locals and rebuilding a literal would put explicit `undefined`s
      // back in.
      const { base: _base, ...fragment } = splitTarget(target)
      cx.place(
        lineEnd,
        Decoration.widget({
          widget: new TransclusionBodyWidget(resolution.path, fragment, loadNote.bind(provider)),
          side: 1,
          block: true,
          obsKind: 'block-widget',
        }),
      )
      return false
    },
  },
  clicks: [openEmbed],
  // Hosts signal source-note changes via `requestRedraw`; the cache then
  // refreshes each entry on next sight and redraws only on changed output.
  extensions: EditorView.updateListener.of((update) => {
    if (update.transactions.some((tr) => tr.effects.some((e) => e.is(redrawEffect)))) {
      transclusionCache.markStale()
    }
  }),
})
