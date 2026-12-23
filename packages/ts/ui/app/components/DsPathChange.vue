<script lang="ts">
/** @experimental */
/**
 * Shared shape for `DsPathChange` and `DsPathChangeTree` — a path change
 * rendered as before/after folder trees instead of a flattened `a → b` string.
 */
export type DsPathChangeKind = 'rename' | 'move' | 'delete' | 'restore'

/** How many links in other files get rewritten and, optionally, the paths of those files. */
export interface DsPathChangeLinks {
  count: number
  paths?: string[]
}

/** One rendered node of a before/after tree. */
export interface DsPathChangeNode {
  /** Stable key — the full segment path down to this node. */
  key: string
  label: string
  isFile: boolean
  /** Carries the "changed" (renamed/moved/added/removed) treatment. */
  changed: boolean
  /** With `changed`, on the after side: changed in place, not added. */
  modified?: boolean
  children?: DsPathChangeNode[]
}

export interface DsPathChangeResult {
  /** The shared leading folder chain, rendered once above both columns. */
  ancestor: string[]
  before: DsPathChangeNode | null
  after: DsPathChangeNode | null
}

function segments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0)
}

function commonPrefix(a: string[], b: string[]): string[] {
  const out: string[] = []
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) break
    out.push(a[i]!)
  }
  return out
}

/**
 * The shared trailing segments of two remainders, in root-to-leaf order —
 * the tail the destination reused unchanged (the leaf file, or a whole
 * untouched sub-path). Matching works backward from the leaf and stops at
 * the first mismatch, so it never reaches past the shorter remainder.
 */
function commonSuffix(a: string[], b: string[]): string[] {
  const out: string[] = []
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const ai = a[a.length - 1 - i]!
    const bi = b[b.length - 1 - i]!
    if (ai !== bi) break
    out.unshift(ai)
  }
  return out
}

/** Index of the folder that owns the leaf — its parent when the leaf is a
 * file, or the leaf itself when the leaf is a folder (a trailing `/`). */
function folderIndexOf(remainder: string[], leafIsFile: boolean): number {
  return leafIsFile ? remainder.length - 2 : remainder.length - 1
}

/**
 * Peer paths (relative to the bundle folder) merged into a small tree —
 * two peers sharing a leading folder (`references/a.md`,
 * `references/b.md`) collapse into one `references` node.
 */
function buildPeerTree(
  basePath: string,
  peerPaths: string[],
  changed: boolean,
): DsPathChangeNode[] {
  interface Builder {
    file: boolean
    children: Map<string, Builder>
  }
  const root: Builder = { file: false, children: new Map() }
  for (const peer of peerPaths) {
    const segs = segments(peer)
    let cur = root
    for (let i = 0; i < segs.length; i++) {
      const label = segs[i]!
      const isLeaf = i === segs.length - 1
      let next = cur.children.get(label)
      if (!next) {
        next = { file: isLeaf, children: new Map() }
        cur.children.set(label, next)
      }
      cur = next
    }
  }
  function toNodes(builder: Builder, pathPrefix: string): DsPathChangeNode[] {
    return [...builder.children.entries()].map(([label, b]) => {
      const key = `${pathPrefix}/${label}`
      const children = toNodes(b, key)
      return {
        key,
        label,
        isFile: b.file,
        changed,
        children: children.length > 0 ? children : undefined,
      }
    })
  }
  return toNodes(root, basePath)
}

/**
 * Rename/move builder: aligns the two remainders from both ends. The
 * leading match already became the ancestor breadcrumb; `middleLen` marks
 * off the rest — the trailing `remainder.length - middleLen` segments are
 * the tail the destination reused unchanged (the leaf file, or a whole
 * untouched sub-path), so only the leading `middleLen` segments carry the
 * changed treatment. When the trailing match would swallow this side's
 * entire remainder (`middleLen === 0`), the first trailing segment is
 * promoted to changed instead, so the new (or old) parent relationship
 * still reads as a change rather than the side going fully plain. Peers
 * ride along unchanged, attached at the bundle folder.
 */
function buildAlignedSide(
  remainder: string[],
  middleLen: number,
  endsWithSlash: boolean,
  peers: string[],
): DsPathChangeNode | null {
  if (remainder.length === 0) return null
  const leafIsFile = !endsWithSlash
  const folderIndex = folderIndexOf(remainder, leafIsFile)
  const promoteFirstTrailing = middleLen === 0
  let node: DsPathChangeNode | undefined
  for (let i = remainder.length - 1; i >= 0; i--) {
    const isLeaf = i === remainder.length - 1
    const isFile = isLeaf && leafIsFile
    const changed = i < middleLen || (promoteFirstTrailing && i === 0)
    const children: DsPathChangeNode[] = node ? [node] : []
    if (i === folderIndex && peers.length > 0) {
      children.push(...buildPeerTree(remainder.slice(0, i + 1).join('/'), peers, false))
    }
    node = {
      key: remainder.slice(0, i + 1).join('/'),
      label: remainder[i]!,
      isFile,
      changed,
      children: children.length > 0 ? children : undefined,
    }
  }
  return node ?? null
}

/** The path ends in a file named after its folder (`review/review.md`), so the folder is the entry. */
function isBundleFile(path: string[]): boolean {
  return path.length > 1 && path.at(-1)!.replace(/\.[^.]*$/, '') === path.at(-2)
}

/**
 * Delete/restore builder: `from` (a path) and `to` (a trash path, or
 * vice versa for restore) live in structurally unrelated trees, so a
 * depth-by-depth compare would flag ordinary ancestor folders it happens
 * to line up against. Instead only the entry itself carries the changed
 * treatment: the leaf, and the bundle folder it goes with when it is a
 * bundle's file (see `isBundleFile`). Everything above it in the chain is
 * plain context. Peers move with the entry, so they carry the treatment
 * too (unlike a rename/move, where they are untouched).
 */
function buildTrailingUnitSide(
  remainder: string[],
  endsWithSlash: boolean,
  peers: string[],
  peersMove: boolean,
): DsPathChangeNode | null {
  if (remainder.length === 0) return null
  const leafIsFile = !endsWithSlash
  const unitLen = leafIsFile && (peersMove || isBundleFile(remainder)) ? 2 : 1
  const unitStart = remainder.length - unitLen
  const folderIndex = folderIndexOf(remainder, leafIsFile)
  let node: DsPathChangeNode | undefined
  for (let i = remainder.length - 1; i >= 0; i--) {
    const isLeaf = i === remainder.length - 1
    const isFile = isLeaf && leafIsFile
    const children: DsPathChangeNode[] = node ? [node] : []
    if (i === folderIndex && peers.length > 0) {
      children.push(...buildPeerTree(remainder.slice(0, i + 1).join('/'), peers, true))
    }
    node = {
      key: remainder.slice(0, i + 1).join('/'),
      label: remainder[i]!,
      isFile,
      changed: i >= unitStart,
      children: children.length > 0 ? children : undefined,
    }
  }
  return node ?? null
}

/**
 * Splits `from`/`to` into a shared ancestor chain plus a before/after
 * tree of whatever diverges, per `kind` (see the two builders above).
 */
export function computePathChange(input: {
  from: string
  to: string | null
  kind: DsPathChangeKind
  children?: string[]
  /** Peers move along though `children` leaves them out. Defaults to whether it lists any. */
  peersMove?: boolean
}): DsPathChangeResult {
  const peers = input.children ?? []
  const peersMove = input.peersMove ?? peers.length > 0
  const fromSegs = segments(input.from)
  const toSegs = input.to != null ? segments(input.to) : []
  const ancestor = commonPrefix(fromSegs, toSegs)
  const beforeRemainder = fromSegs.slice(ancestor.length)
  const afterRemainder = input.to != null ? toSegs.slice(ancestor.length) : []

  if (input.kind === 'rename' || input.kind === 'move') {
    // Align from both ends: the ancestor above already absorbed the shared
    // lead; `trailingShared` is the shared tail (e.g. the leaf file, or a
    // whole untouched sub-path) — whatever is left between the two is the
    // actual change.
    const trailingShared = commonSuffix(beforeRemainder, afterRemainder)
    const beforeMiddleLen = beforeRemainder.length - trailingShared.length
    const afterMiddleLen = afterRemainder.length - trailingShared.length
    return {
      ancestor,
      before: buildAlignedSide(beforeRemainder, beforeMiddleLen, input.from.endsWith('/'), peers),
      after:
        input.to != null
          ? buildAlignedSide(afterRemainder, afterMiddleLen, input.to.endsWith('/'), peers)
          : null,
    }
  }

  return {
    ancestor,
    before: buildTrailingUnitSide(beforeRemainder, input.from.endsWith('/'), peers, peersMove),
    after:
      input.to != null
        ? buildTrailingUnitSide(afterRemainder, input.to.endsWith('/'), peers, peersMove)
        : null,
  }
}

const OPERATION_VERBS: Record<DsPathChangeKind, string> = {
  rename: 'Rename',
  move: 'Move',
  delete: 'Delete',
  restore: 'Restore',
}

/**
 * The component's accessible name — the operation, spelled out with both
 * endpoints. With no `to`, it says "permanently" only when `permanent` is set:
 * a delete to the trash can also have no destination path to show.
 */
export function describeOperation(
  kind: DsPathChangeKind,
  from: string,
  to: string | null,
  permanent = false,
): string {
  if (to == null) return `${OPERATION_VERBS[kind]} ${from}${permanent ? ' permanently' : ''}`
  return `${OPERATION_VERBS[kind]} ${from} to ${to}`
}
</script>

<script setup lang="ts">
// `DsPathChange` — previews a rename, move, delete or restore as before/
// after folder trees, so the reader recognizes the change with the same
// eye they already use for a file tree, instead of re-parsing two long
// paths wrapped across a monospace line.
//
// The shared leading folders (everything `from` and `to` agree on) render
// once as a breadcrumb; below it, a before column and an after column
// each render whatever diverges as a small indented tree. A `delete` with
// no destination to show (`to: null`) renders only the before column, its
// entry marked removed.
//
// Do NOT use for a change with no folder structure to show (e.g. a
// single-line field edit) — this exists specifically to make deep
// paths scannable as trees.
//
// Consumes: DsPathChangeTree, `--ds-status-success`/`-warning`/`-error`(-wash),
// `--ds-text-*`, `--ds-accent`, `--ds-border-subtle`, `--ds-radius-xs`.
import { computed } from 'vue'
import DsPathChangeTree from './DsPathChangeTree.vue'

const props = withDefaults(
  defineProps<{
    /** Path the change starts from. */
    from: string
    /** Path the change ends at, or `null` for a delete with no destination to show. */
    to?: string | null
    /** A delete that skips the trash. With `to: null`, the accessible name then says "permanently". */
    permanent?: boolean
    kind: DsPathChangeKind
    /**
     * Peer file paths, relative to the bundle folder, that move alongside `from`/`to`. A delete or
     * restore marks the folder too when there are any, or when the file is named after it.
     */
    children?: string[]
    /** How many links in other files get rewritten and, optionally, the paths of those files. */
    links?: DsPathChangeLinks
    /** Forces the stacked, single-column layout and collapses peers into a summary line. */
    dense?: boolean
  }>(),
  { to: null, permanent: false, children: () => [], links: undefined, dense: false },
)

const change = computed(() =>
  computePathChange({
    from: props.from,
    to: props.to ?? null,
    kind: props.kind,
    // Dense hides peers from the tree in favor of the one-line summary below.
    children: props.dense ? [] : props.children,
    peersMove: (props.children?.length ?? 0) > 0,
  }),
)

const accessibleName = computed(() =>
  describeOperation(props.kind, props.from, props.to ?? null, props.permanent),
)

const peerSummaryText = computed(() => {
  const count = props.dense ? (props.children?.length ?? 0) : 0
  if (count === 0) return null
  return count === 1 ? '1 peer file moves with it.' : `${count} peer files move with it.`
})

const linksSummaryText = computed(() => {
  const count = props.links?.count ?? 0
  if (count === 0) return null
  return count === 1
    ? '1 link in another file will be rewritten.'
    : `${count} links in other files will be rewritten.`
})

const hasLinkPaths = computed(() => (props.links?.paths?.length ?? 0) > 0)
</script>

<template>
  <section class="flex flex-col gap-3 text-xs" :aria-label="accessibleName">
    <ol
      v-if="change.ancestor.length > 0"
      class="m-0 flex list-none flex-wrap items-center gap-1 p-0 text-(--ds-text-muted)"
    >
      <template v-for="(seg, i) in change.ancestor" :key="`${seg}-${i}`">
        <li class="flex items-center gap-1">
          <UIcon name="i-lucide-folder" class="size-3.5 shrink-0" />
          <span class="truncate">{{ seg }}</span>
        </li>
        <li v-if="i < change.ancestor.length - 1" aria-hidden="true" class="flex items-center">
          <UIcon name="i-lucide-chevron-right" class="size-3 shrink-0" />
        </li>
      </template>
    </ol>

    <div
      class="grid gap-4"
      :class="dense ? 'grid-cols-1' : 'grid-cols-[repeat(auto-fit,minmax(200px,1fr))]'"
    >
      <div v-if="change.before" class="min-w-0">
        <h4 class="m-0 mb-1 text-[11px] font-medium tracking-wide text-(--ds-text-label) uppercase">
          Before
        </h4>
        <ul aria-label="Before" class="m-0 flex list-none flex-col gap-0.5 p-0">
          <DsPathChangeTree :node="change.before" side="before" />
        </ul>
      </div>
      <div v-if="change.after" class="min-w-0">
        <h4 class="m-0 mb-1 text-[11px] font-medium tracking-wide text-(--ds-text-label) uppercase">
          After
        </h4>
        <ul aria-label="After" class="m-0 flex list-none flex-col gap-0.5 p-0">
          <DsPathChangeTree :node="change.after" side="after" />
        </ul>
      </div>
    </div>

    <p v-if="peerSummaryText" class="m-0 text-(--ds-text-secondary)">{{ peerSummaryText }}</p>

    <div v-if="linksSummaryText" class="flex flex-col gap-1">
      <p class="m-0 text-(--ds-text-secondary)">{{ linksSummaryText }}</p>
      <details v-if="hasLinkPaths">
        <summary class="cursor-pointer text-(--ds-accent) select-none">Show files</summary>
        <ul
          class="m-0 mt-1 flex list-none flex-col gap-0.5 p-0 pl-4 font-mono text-(--ds-text-muted)"
        >
          <li v-for="(p, i) in links!.paths" :key="i" class="truncate">{{ p }}</li>
        </ul>
      </details>
    </div>
  </section>
</template>
