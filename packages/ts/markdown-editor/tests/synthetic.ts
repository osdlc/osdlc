/**
 * Deterministic synthetic markdown notes.
 *
 * Imported by the benchmarks and the tests to get a note of a chosen size that
 * exercises every construct the live preview renders. The same `(lines, seed)`
 * must always produce byte-identical output, so the only randomness is the
 * seeded LCG below. No imports and no node/DOM APIs.
 */

interface Rng {
  /** Integer in `[0, n)`. */
  int(n: number): number
  pick<T>(xs: readonly T[]): T
}

/** Park–Miller minimal standard. `16807 * 2^31 < 2^53`, so the product is exact. */
function lcg(seed: number): Rng {
  let state = (Math.abs(Math.trunc(seed)) % 2147483646) + 1
  const next = (): number => (state = (state * 16807) % 2147483647)
  // A few draws so nearby seeds do not start on nearby values.
  for (let i = 0; i < 4; i++) next()
  return {
    int: (n) => next() % n,
    pick: (xs) => xs[next() % xs.length] as (typeof xs)[number],
  }
}

const WORDS = [
  'alpha',
  'beacon',
  'cadence',
  'delta',
  'ember',
  'fjord',
  'granite',
  'harbor',
  'isotope',
  'juniper',
  'kernel',
  'lattice',
  'meridian',
  'nimbus',
  'orbit',
  'pylon',
  'quartz',
  'ridge',
  'signal',
  'tundra',
  'umbra',
  'vector',
  'willow',
  'zenith',
] as const

const TARGETS = [
  'Getting Started',
  'Design Notes',
  'Meeting 2026-03-04',
  'Reading List',
  'Glossary',
  'Architecture',
  'Weekly Review',
  'Ideas',
] as const

const TAGS = ['draft', 'idea', 'todo', 'reference', 'question'] as const
const NESTED_TAGS = ['area/writing', 'project/bench', 'status/open', 'type/note'] as const
const CALLOUTS = ['note', 'tip', 'warning', 'info'] as const
const STATUSES = ['open', 'done', 'blocked', 'review'] as const
const FORMULAS = [
  'E = mc^2',
  'a^2 + b^2 = c^2',
  '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
  '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
] as const

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** `min..max` lowercase words joined by spaces, no terminal punctuation. */
function clause(r: Rng, min: number, max: number): string {
  const n = min + r.int(max - min + 1)
  const out: string[] = []
  for (let i = 0; i < n; i++) out.push(r.pick(WORDS))
  return out.join(' ')
}

const sentence = (r: Rng, min = 5, max = 9): string => `${cap(clause(r, min, max))}.`
const title = (r: Rng): string => clause(r, 2, 3).split(' ').map(cap).join(' ')

type Block = (r: Rng) => string[]

const HR: Block = () => ['---']

/**
 * One generator per construct. Every block returns at least one line and no
 * blank lines; the driver inserts the blank separators. A full pass over the
 * list is ~70 lines, so any note past that has every construct at least once.
 */
const BLOCKS: Block[] = [
  // ATX headings, every depth.
  ...[1, 2, 3, 4, 5, 6].map((depth): Block => (r) => [`${'#'.repeat(depth)} ${title(r)}`]),

  // Paragraph with inline emphasis, highlight and an external link.
  (r) => {
    const lines = [
      `${cap(clause(r, 3, 6))} **${clause(r, 1, 2)}** ${clause(r, 2, 4)} *${r.pick(WORDS)}*.`,
      `${cap(clause(r, 2, 5))} ==${clause(r, 1, 2)}== ${clause(r, 2, 3)} [${clause(r, 1, 2)}](https://example.com/${r.pick(WORDS)}/${r.pick(WORDS)}).`,
    ]
    if (r.int(2)) lines.push(sentence(r))
    return lines
  },

  // Wikilinks (plain and aliased) and tags.
  (r) => [
    `${cap(clause(r, 2, 4))} [[${r.pick(TARGETS)}]] ${clause(r, 2, 4)} [[${r.pick(TARGETS)}|${r.pick(WORDS)}]].`,
    `Tags: #${r.pick(TAGS)} #${r.pick(NESTED_TAGS)}${r.int(2) ? ` #${r.pick(TAGS)}` : ''}`,
  ],

  // Embed.
  () => ['![[img.png]]'],

  // Bullet list, sometimes with one nested item.
  (r) => {
    const n = 3 + r.int(3)
    const lines: string[] = []
    for (let i = 0; i < n; i++) {
      lines.push(`- ${sentence(r, 3, 7)}`)
      if (i === 1 && r.int(2)) lines.push(`  - ${sentence(r, 3, 6)}`)
    }
    return lines
  },

  // Numbered list.
  (r) => {
    const n = 3 + r.int(3)
    const lines: string[] = []
    for (let i = 1; i <= n; i++) lines.push(`${i}. ${sentence(r, 3, 7)}`)
    return lines
  },

  // Task list: always one open and one done, then a random tail.
  (r) => {
    const lines = [`- [ ] ${sentence(r, 3, 6)}`, `- [x] ${sentence(r, 3, 6)}`]
    const extra = 1 + r.int(2)
    for (let i = 0; i < extra; i++) lines.push(`- [${r.int(2) ? 'x' : ' '}] ${sentence(r, 3, 6)}`)
    return lines
  },

  // JavaScript fence.
  (r) => {
    const fn = r.pick(WORDS)
    const a = r.pick(WORDS)
    const b = r.pick(WORDS)
    return [
      '```js',
      `export function ${fn}(${a}, ${b}) {`,
      `  return ${a} * ${b} + ${r.int(100)}`,
      '}',
      '```',
    ]
  },

  // Mermaid fence.
  (r) => [
    '```mermaid',
    'graph TD',
    `  A[${title(r)}] --> B{${cap(r.pick(WORDS))}?}`,
    `  B -->|yes| C[${title(r)}]`,
    `  B -->|no| D[${title(r)}]`,
    '```',
  ],

  // GFM table: header, separator, three rows.
  (r) => {
    const lines = ['| Name | Count | Status |', '| --- | ---: | --- |']
    for (let i = 0; i < 3; i++)
      lines.push(`| ${cap(r.pick(WORDS))} | ${r.int(1000)} | ${r.pick(STATUSES)} |`)
    return lines
  },

  // Callout.
  (r) => {
    const lines = [`> [!${r.pick(CALLOUTS)}] ${title(r)}`, `> ${sentence(r)}`]
    if (r.int(2)) lines.push(`> ${sentence(r)}`)
    return lines
  },

  HR,

  // Display math.
  (r) => ['$$', r.pick(FORMULAS), '$$'],

  // HTML details block.
  (r) => ['<details>', `<summary>${title(r)}</summary>`, sentence(r), '</details>'],
]

function shuffle(xs: number[], r: Rng): void {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = r.int(i + 1)
    const t = xs[i] as number
    xs[i] = xs[j] as number
    xs[j] = t
  }
}

/**
 * A markdown note of exactly `lines` lines (no trailing newline). Blocks are
 * emitted in a freshly shuffled cycle each pass, separated by blank lines;
 * the last block is truncated to fit. `lines <= 0` returns `''`.
 */
export function syntheticNote(lines: number, seed = 1): string {
  const n = Math.floor(lines)
  if (!(n >= 1)) return ''

  const r = lcg(seed)
  const out: string[] = []
  const order = BLOCKS.map((_, i) => i)
  const hr = BLOCKS.indexOf(HR)

  while (out.length < n) {
    shuffle(order, r)
    // A leading `---` would read as a frontmatter fence.
    if (out.length === 0 && order[0] === hr) {
      order[0] = order[order.length - 1] as number
      order[order.length - 1] = hr
    }
    for (const i of order) {
      if (out.length >= n) break
      // Skip the separator when only one line remains so the note never ends blank.
      if (out.length > 0 && out.length + 1 < n) out.push('')
      for (const line of (BLOCKS[i] as Block)(r)) {
        if (out.length >= n) break
        out.push(line)
      }
    }
  }
  return out.join('\n')
}
