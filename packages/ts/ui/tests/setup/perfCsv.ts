/**
 * Generated CSV fixtures for the data grid's perf budgets (S-0019 rule 10:
 * generated in code, the same on every run, never committed). Shared by the
 * logic budgets (`tests/dataGridPerf.test.ts`) and the perf stories
 * (`DDataGridFile.perf.stories.ts`).
 *
 * Columns of every type the grid infers: id (number), title (text, some
 * quoted around a comma), started (date), done (checkbox, yes/no), amount
 * (number), tags (list), note (text, some quoted around a line break or a
 * doubled quote), link (URL or wikilink). Every 97th row is short (no note,
 * no link): a ragged row with its read problem.
 */

/** A small seeded PRNG (mulberry32), so a fixture is the same on every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['alpha', 'river', 'stone', 'garden', 'north', 'paper', 'ember', 'quiet', 'lantern']
const TAGS = ['sf', 'classic', 'long', 'short', 'fiction', 'notes']

export const PERF_CSV_HEADER = 'id,title,started,done,amount,tags,note,link'

/** A CSV of `rows` body rows (plus the header), LF line endings, trailing newline. */
export function perfCsv(rows: number, seed = 7): string {
  const rand = prng(seed)
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!
  const lines = [PERF_CSV_HEADER]
  for (let i = 0; i < rows; i++) {
    const title = i % 5 === 0 ? `"${pick(WORDS)}, ${pick(WORDS)}"` : `${pick(WORDS)} ${pick(WORDS)}`
    const month = String((i % 12) + 1).padStart(2, '0')
    const day = String((i % 28) + 1).padStart(2, '0')
    const started = `20${20 + (i % 7)}-${month}-${day}`
    const done = rand() < 0.5 ? 'yes' : 'no'
    const amount = (rand() * 1000).toFixed(2)
    const tags = `${pick(TAGS)};${pick(TAGS)}`
    const note =
      i % 11 === 0
        ? `"line one\nline two of ${i}"`
        : i % 13 === 0
          ? `"said ""${pick(WORDS)}"""`
          : pick(WORDS)
    const link = i % 3 === 0 ? `[[Note ${i % 50}]]` : `https://example.org/${i}`
    lines.push(
      i % 97 === 0
        ? [i, title, started, done, amount, tags].join(',')
        : [i, title, started, done, amount, tags, note, link].join(','),
    )
  }
  return `${lines.join('\n')}\n`
}
