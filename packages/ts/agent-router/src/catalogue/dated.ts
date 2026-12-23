const DATED = /^(.+)-(\d{8})$/

/** The undated base of a dated model id (`claude-haiku-4-5-20251001`), or `undefined` when `id` has no date. */
export function undatedId(id: string): string | undefined {
  return DATED.exec(id)?.[1]
}
