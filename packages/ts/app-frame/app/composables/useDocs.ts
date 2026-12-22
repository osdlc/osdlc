/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * Documentation contributed by modules — the manual, assembled from the layers
 * that own the features it documents.
 *
 * A module ships its pages in its own layer and declares them the same way it
 * declares nav rows and commands — `contributes.docs` — so the help surface is
 * assembled from whatever the product happens to include, with no list of
 * chapters maintained anywhere. Like `settings`, the declarations are plain
 * manifest data that {@link registerModule} forwards into this store before
 * the module's `setup` runs. Why a page's markdown is a loader:
 * {@link DocPageDecl.source}.
 */
import { computed, reactive, type ComputedRef } from 'vue'
import type { DocPageDecl } from './useContributions'

/**
 * A page plus the module it came from. What the registry stores.
 *
 * @experimental
 */
export interface RegisteredDoc extends DocPageDecl {
  /** Contributing module's id. Stamped at registration; never self-declared. */
  from: string
  /** Contributing module's title, for the chapter heading. */
  fromTitle: string
}

interface DocsState {
  docs: RegisteredDoc[]
}

// SPA-only singleton (`ssr: false` everywhere), mirroring useSettings.ts.
const state = reactive<DocsState>({ docs: [] })

/**
 * Register one documentation page.
 *
 * `from` is a parameter rather than a field on the declaration for the reason
 * every other contribution stamps it: a module may only speak for itself, and
 * a declaration that could name its own origin could name someone else's.
 *
 * @experimental
 */
export function registerDoc(from: string, fromTitle: string, page: DocPageDecl): () => void {
  if (state.docs.some((doc) => doc.from === from && doc.id === page.id)) {
    console.warn(`[docs] duplicate doc id ignored: ${from}/${page.id}`)
    return () => {}
  }
  state.docs.push({ ...page, from, fromTitle })
  const registered = state.docs[state.docs.length - 1]!
  return () => {
    const index = state.docs.indexOf(registered)
    if (index !== -1) state.docs.splice(index, 1)
  }
}

/**
 * Every registered page, in chapter then page order.
 *
 * @experimental
 */
export function useDocs(): ComputedRef<readonly RegisteredDoc[]> {
  return computed(() => sortDocs(state.docs))
}

/**
 * Pages grouped into chapters, one per contributing module.
 *
 * Chapters keep registration order rather than alphabetising. Nuxt runs layer
 * plugins in the reverse of a product's `extends` list, so the experience named
 * last registers first and leads the manual. A module that waits on `inject`
 * registers its pages once its keys are provided.
 *
 * @experimental
 */
export function useDocChapters(): ComputedRef<readonly DocChapter[]> {
  return computed(() => {
    const chapters: DocChapter[] = []
    for (const doc of sortDocs(state.docs)) {
      const existing = chapters.find((chapter) => chapter.from === doc.from)
      if (existing) {
        existing.pages.push(doc)
        continue
      }
      chapters.push({ from: doc.from, title: doc.fromTitle, pages: [doc] })
    }
    return chapters
  })
}

/**
 * One module's pages.
 *
 * @experimental
 */
export interface DocChapter {
  from: string
  title: string
  pages: RegisteredDoc[]
}

/**
 * The page this address names, or undefined.
 *
 * @experimental
 */
export function findDoc(address: string | undefined): RegisteredDoc | undefined {
  if (!address) return undefined
  const [from, ...rest] = address.split('/')
  const id = rest.join('/')
  return state.docs.find((doc) => doc.from === from && doc.id === id)
}

/**
 * The address a page is opened by: `<module>/<id>`.
 *
 * Module-qualified because ids are only unique within a module, and two
 * experiences both shipping `getting-started` is the expected case, not a
 * collision to design away.
 *
 * @experimental
 */
export function docAddress(doc: Pick<RegisteredDoc, 'from' | 'id'>): string {
  return `${doc.from}/${doc.id}`
}

/**
 * The first page of the first chapter — what `/help` opens with.
 *
 * @experimental
 */
export function firstDoc(): RegisteredDoc | undefined {
  return sortDocs(state.docs)[0]
}

/**
 * Empty the registry. Test-only.
 *
 * @experimental
 */
export function resetDocs(): void {
  state.docs.splice(0, state.docs.length)
}

/** Registration order across chapters; `order` then title within one. */
function sortDocs(docs: readonly RegisteredDoc[]): RegisteredDoc[] {
  const chapterOrder: string[] = []
  for (const doc of docs) {
    if (!chapterOrder.includes(doc.from)) chapterOrder.push(doc.from)
  }
  return [...docs].sort((a, b) => {
    if (a.from !== b.from) {
      return chapterOrder.indexOf(a.from) - chapterOrder.indexOf(b.from)
    }
    const byOrder = (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
    return byOrder !== 0 ? byOrder : a.title.localeCompare(b.title)
  })
}
