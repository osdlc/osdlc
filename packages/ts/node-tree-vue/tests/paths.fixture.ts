/**
 * Path fixtures, generated in code and the same on every run. Imports
 * nothing, so the budget tests can use them.
 */

export interface VaultPathsOptions {
  /** Add one top-level `bulk/` folder holding this many files. */
  bulk?: number
}

/**
 * `n` paths four levels deep: `area-<0..9>/project-<0..99>/part-<0..2499>/note-<i>.md`.
 * At 50,000 that is 2,610 folders, 20 files in each `part-*`.
 */
export function vaultPaths(n: number, options: VaultPathsOptions = {}): string[] {
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    out.push(`area-${i % 10}/project-${i % 100}/part-${i % 2500}/note-${i}.md`)
  }
  for (let i = 0; i < (options.bulk ?? 0); i++) {
    out.push(`bulk/file-${String(i).padStart(4, '0')}.md`)
  }
  return out
}

/** Every folder of `paths`, each once, parents first. */
export function foldersOf(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  for (const path of paths) {
    for (let cut = path.indexOf('/'); cut >= 0; cut = path.indexOf('/', cut + 1)) {
      seen.add(path.slice(0, cut))
    }
  }
  return [...seen]
}

/** A small vault with real-looking names, for tests. */
export const SMALL_VAULT: readonly string[] = [
  'inbox/call-notes.md',
  'inbox/reading-list.md',
  'journal/2026-09-27.md',
  'journal/2026-09-28.md',
  'journal/2026-09-29.md',
  'projects/garden/beds.md',
  'projects/garden/compost.md',
  'projects/garden/seeds.md',
  'projects/house/kitchen.md',
  'projects/house/roof.md',
  'projects/house/paint/colours.md',
  'projects/house/paint/quotes.md',
  'reference/recipes/bread.md',
  'reference/recipes/soup.md',
  'reference/tools.md',
  'README.md',
  'todo.md',
]

/** A second vault, for tests with two sections. */
export const WORK_VAULT: readonly string[] = [
  'clients/acme/brief.md',
  'clients/acme/invoices.md',
  'clients/globex/brief.md',
  'meetings/2026-09-29.md',
  'plan.md',
]

/** Labels too long for a narrow pane. */
export const LONG_LABEL_VAULT: readonly string[] = [
  'a-folder-with-a-very-long-name-indeed/meeting-notes-from-the-quarterly-planning-session.md',
  'a-folder-with-a-very-long-name-indeed/short.md',
  'another-folder-whose-name-does-not-fit/the-longest-file-name-anyone-has-ever-written-down.md',
  'a-root-note-with-a-name-that-goes-on-and-on-and-on.md',
  'short.md',
]

/**
 * The paged source's vault: 70 root notes and two folders (72 root nodes, so
 * a page of 50 truncates), `inbox/` with 120 notes and `projects/` with three
 * folders of 8.
 */
export function lazyPaths(): string[] {
  const out: string[] = []
  const pad = (i: number) => String(i).padStart(3, '0')
  for (let i = 0; i < 120; i++) out.push(`inbox/note-${pad(i)}.md`)
  for (const p of ['alpha', 'beta', 'gamma']) {
    for (let i = 0; i < 8; i++) out.push(`projects/${p}/task-${pad(i)}.md`)
  }
  for (let i = 0; i < 70; i++) out.push(`note-${pad(i)}.md`)
  return out
}
