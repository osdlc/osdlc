/**
 * Reading what `gh api --paginate` prints. gh writes one response after
 * another with nothing between them, so the output is not one JSON document:
 *
 *  - GraphQL pages, and REST pages that are objects, are concatenated:
 *    `{…}{…}`.
 *  - Older gh (seen on 2.4.0 and 2.23.0) concatenates REST array pages too:
 *    `[1][2]`.
 *  - Newer gh (seen on 2.45.0 to 2.103.3) splices REST array pages into one
 *    array: `[1,2]`. It does this on the bytes, so empty first pages leave a
 *    comma with nothing before it, `[,1]`, which is not JSON. A run that
 *    fails partway leaves the array open: `[1,2{"message":…}`.
 *
 * `--slurp` would print one array of pages instead, but gh knows it only from
 * 2.48.0, later than the gh that Debian and Ubuntu package.
 */

/** The index after the object or array that opens at `start`, or -1 when it is not closed. */
function endOfContainer(text: string, start: number): number {
  // An escape is one mark, so an escaped quote does not close its string.
  const marks = /\\[\s\S]|["{}[\]]/g
  marks.lastIndex = start
  let depth = 0
  let quoted = false
  for (let m = marks.exec(text); m !== null; m = marks.exec(text)) {
    const mark = m[0]
    if (mark === '"') quoted = !quoted
    else if (quoted || mark.length > 1) continue
    else if (mark === '{' || mark === '[') depth += 1
    else if (--depth === 0) return marks.lastIndex
  }
  return -1
}

/**
 * The JSON values `gh api --paginate` printed, in order: one per page, except
 * that newer gh has already joined REST array pages into one array. For a REST
 * list, `parseJsonPages(stdout)?.flat()` is therefore the items on every gh
 * version. Do not count the values to count REST pages.
 *
 * `null` when the output is empty or any part of it does not parse, as when it
 * was cut short inside a value. Output cut between two values reads as
 * complete, so check the run's exit code and `outputIncomplete` first.
 */
export function parseJsonPages(text: string): unknown[] | null {
  const values: unknown[] = []
  const space = /[ \t\n\r]*/y // JSON's own white space
  let at = 0
  for (;;) {
    space.lastIndex = at
    space.exec(text)
    at = space.lastIndex
    if (at >= text.length) break
    const open = text[at]
    // A value that is not an object or array has no boundary of its own, so
    // it is read only as the last one.
    const end = open === '{' || open === '[' ? endOfContainer(text, at) : text.length
    if (end === -1) return null
    let value = text.slice(at, end)
    // gh's splice of an empty first page: `[,1]`. No JSON starts this way.
    if (values.length === 0 && open === '[') value = value.replace(/^\[([ \t\n\r]*),/, '[$1')
    try {
      values.push(JSON.parse(value))
    } catch {
      return null
    }
    at = end
  }
  return values.length === 0 ? null : values
}
