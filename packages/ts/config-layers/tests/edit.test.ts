/**
 * `setPath` / `unsetPath`: dotted-path edits built on `@osdlc/yaml-splice`.
 * Every case asserts the exact output text. An edit may change only the
 * edited value's lines.
 */

import { describe, expect, test } from 'vitest'

import { parse } from 'yaml'

import { reconcileYaml, rewriteMigrated, setPath, unsetPath } from '../src/edit.ts'

const FIXTURE = `# Project config.   Odd  spacing is deliberate.

jobs:
  check:
    - make test     # the gate

service:   # request limits
  limits:
    pool:
      # How many requests run at once.
      size:       5
  max_queued: 20   # informational

  features:
    alpha: true
    beta:  false
site_dir: 'site'
`

describe('setPath', () => {
  test('a nested scalar: only that value changes, every other byte survives', () => {
    expect(setPath(FIXTURE, ['service', 'limits', 'pool', 'size'], 3)).toBe(
      FIXTURE.replace('size:       5', 'size: 3'),
    )
  })

  test('a doubly nested scalar keeps its sibling spacing and comments', () => {
    expect(setPath(FIXTURE, ['service', 'features', 'beta'], true)).toBe(
      FIXTURE.replace('beta:  false', 'beta: true'),
    )
  })

  test('a record entry value replaced with a list (the old trailing comment moves to the header line of the key)', () => {
    const out = setPath(FIXTURE, ['jobs', 'check'], ['make test', 'make lint'])
    expect(out).toBe(
      FIXTURE.replace(
        '  check:\n    - make test     # the gate\n',
        '  check:     # the gate\n    - make test\n    - make lint\n',
      ),
    )
  })

  test('a missing nested key is appended inside its parent block', () => {
    expect(setPath(FIXTURE, ['service', 'interval_seconds'], 60)).toBe(
      FIXTURE.replace('    beta:  false\n', '    beta:  false\n  interval_seconds: 60\n'),
    )
  })

  test('a missing top-level section is appended with its parents', () => {
    expect(setPath(FIXTURE, ['notify', 'author_notes'], 'summary')).toBe(
      `${FIXTURE}notify:\n  author_notes: summary\n`,
    )
  })

  test('a top-level scalar goes straight through yaml-splice', () => {
    expect(setPath(FIXTURE, ['site_dir'], 'docs/site')).toBe(
      FIXTURE.replace("site_dir: 'site'", 'site_dir: docs/site'),
    )
  })

  test('a flow-map parent is re-rendered as a whole section (fallback)', () => {
    const src = 'a: 1\nhost: { default: terminal }\nz: 2\n'
    expect(setPath(src, ['host', 'default'], 'cmux')).toBe('a: 1\nhost:\n  default: cmux\nz: 2\n')
  })

  test('a bare null parent gets its first key', () => {
    const src = 'service:\nz: 2\n'
    expect(setPath(src, ['service', 'size'], 2)).toBe('service:\n  size: 2\nz: 2\n')
  })

  test('a document without a trailing newline', () => {
    expect(setPath('o:\n  a: 1', ['o', 'a'], 2)).toBe('o:\n  a: 2')
  })

  test('a line of spaces keeps its bytes, inside a block scalar and out', () => {
    const src = 'a:\n  text: |\n    x\n      \n    y\n   \n  \n  n: 1\nz: 1\n'
    const out = setPath(src, ['a', 'n'], 2)
    expect(out).toBe(src.replace('n: 1', 'n: 2'))
    expect(parse(out).a.text).toBe(parse(src).a.text)
    const deep = 'top:\n  a:\n    text: |\n      x\n        \n      y\n    n: 1\n    m: 1\n'
    expect(unsetPath(deep, ['top', 'a', 'n'])).toBe(deep.replace('    n: 1\n', ''))
  })

  test('a new block scalar with a line of spaces is indented whole', () => {
    const value = 'x\n  \ny\n'
    const out = setPath('a:\n  n: 1\n', ['a', 'text'], value)
    expect(parse(out)).toEqual({ a: { n: 1, text: value } })
  })

  test('undefined is refused, not taken as an unset', () => {
    for (const src of ['a: s\nb: 1\n', 'a: {x: 1, y: 2}\nb: 1\n', 'a:\n  x: 1\n']) {
      expect(() => setPath(src, ['a', 'x'], undefined)).toThrow(/not a value/)
    }
  })

  test('a bigint is written as its digits', () => {
    expect(setPath('a:\n  x: 2\n', ['a', 'x'], 10n)).toBe('a:\n  x: 10\n')
    expect(setPath('a:\n  x: 2\n', ['a', 'x'], { n: 10n })).toBe('a:\n  x:\n    n: 10\n')
  })

  test('an edit that would change another value, or not read back, throws', () => {
    // Without `n: 1` between them, the line of spaces would join the scalar above it.
    for (const src of [
      'a:\n  t: |\n    x\n  n: 1\n      \nb: 1\n',
      'r:\n  a:\n    t: |\n      x\n    n: 1\n        \n  z: 1\n',
    ]) {
      const path = src.startsWith('r') ? ['r', 'a', 'n'] : ['a', 'n']
      expect(() => unsetPath(src, path)).toThrow(/the edit would change '.*t' as well/)
      expect(parse(setPath(src, path, 2))).toEqual(parse(src.replace('n: 1', 'n: 2')))
    }
    expect(() => setPath('a:\n  t: s\n      \nb: 1\n', ['a', 't'], 'x\n  \ny\n')).toThrow(
      /does not read back as given/,
    )
  })

  test('an empty path segment is refused', () => {
    expect(() => setPath(FIXTURE, ['service', ''], 1)).toThrow(/invalid key path/)
  })
})

describe('unsetPath', () => {
  test('removes one nested key and nothing else', () => {
    expect(unsetPath(FIXTURE, ['service', 'max_queued'])).toBe(
      FIXTURE.replace('  max_queued: 20   # informational\n', ''),
    )
  })

  test.each(['constructor', 'toString', '__proto__'])(
    'a key named %s is a key like any other',
    (key) => {
      const src = `a:\n  ${key}: 1\n  x: 1\n`
      expect(unsetPath(src, ['a', key])).toBe('a:\n  x: 1\n')
      expect(unsetPath('a:\n  x: 1\n', ['a', key])).toBe('a:\n  x: 1\n')
      expect(unsetPath('a:\n  x: 1\n', ['a', 'x', key])).toBe('a:\n  x: 1\n')
      expect(setPath(src, ['a', key], 2)).toBe(`a:\n  ${key}: 2\n  x: 1\n`)
      // The fallback, which renders the section again.
      expect(setPath('a: s\nb: 1\n', ['a', key], 2)).toBe(`a:\n  ${key}: 2\nb: 1\n`)
      expect(setPath('a: {x: 1}\n', ['a', key, 'y'], 2)).toContain(`${key}:`)
    },
  )

  test('an absent key is a byte-identical no-op', () => {
    expect(unsetPath(FIXTURE, ['service', 'nope'])).toBe(FIXTURE)
    expect(unsetPath(FIXTURE, ['notify', 'author_notes'])).toBe(FIXTURE)
  })

  test('removing the last key of a block removes the emptied parent', () => {
    const src = 'a: 1\nmcp:\n  allow: [x]\nz: 2\n'
    expect(unsetPath(src, ['mcp', 'allow'])).toBe('a: 1\nz: 2\n')
  })

  test('a non-mapping parent leaves the text unchanged (nothing to descend into)', () => {
    // `a` is a scalar (`1`), not a mapping, so `a.x` was never set and there is
    // nothing to unset. The document must not lose `a`.
    expect(unsetPath('a: 1\n', ['a', 'x'])).toBe('a: 1\n')
  })

  test('a non-mapping parent two levels deep also leaves the text unchanged', () => {
    const src = 'a:\n  b: 1\nz: 2\n'
    expect(unsetPath(src, ['a', 'b', 'x'])).toBe(src)
  })

  test('a key never set under an empty flow mapping leaves the text unchanged', () => {
    const src = '# about hosts\nhosts: {}\nhost: a\n'
    expect(unsetPath(src, ['hosts', 'wezterm'])).toBe(src)
    expect(unsetPath('a: {b: 1}\n', ['a', 'x'])).toBe('a: {b: 1}\n')
    expect(unsetPath('a:\n  b: {}\n', ['a', 'b', 'x'])).toBe('a:\n  b: {}\n')
  })

  test('the last key of a flow mapping still removes the emptied parent', () => {
    expect(unsetPath('a: {x: 1}\nz: 2\n', ['a', 'x'])).toBe('z: 2\n')
  })

  test('an ordinary nested unset still removes just the one key (regression guard)', () => {
    const src = 'a:\n  x: 1\n  y: 2\n'
    expect(unsetPath(src, ['a', 'x'])).toBe('a:\n  y: 2\n')
  })

  test('a comment block immediately preceding the removed section is left dangling (documented trade-off)', () => {
    // The edit ignores comments. The comment above `notify:` is not part of
    // that key's span. Removing the section's one key also removes the empty
    // `notify:`, and the comment stays behind.
    const src = `a: 1
# Explanatory comment about notify.
notify:
  author_notes: true
z: 2
`
    expect(unsetPath(src, ['notify', 'author_notes'])).toBe(
      `a: 1\n# Explanatory comment about notify.\nz: 2\n`,
    )
  })
})

describe('the whole-section fallback', () => {
  // These paths cannot be spliced in place, so the section is re-rendered from
  // its value. The exact bytes are the re-render's; the value is what counts.
  test('a block with a line that cannot be dedented still takes the edit', () => {
    const src = 'svc:\n  a: 1\n# a column-0 comment inside the block\n  b: 2\nz: 3\n'
    expect(parse(setPath(src, ['svc', 'a'], 5))).toEqual({ svc: { a: 5, b: 2 }, z: 3 })
    expect(parse(unsetPath(src, ['svc', 'a']))).toEqual({ svc: { b: 2 }, z: 3 })
  })

  test('setting under a scalar or a sequence replaces it with a mapping', () => {
    expect(parse(setPath('a: 1\nz: 2\n', ['a', 'x'], 5))).toEqual({ a: { x: 5 }, z: 2 })
    expect(parse(setPath('a: [1]\nz: 2\n', ['a', 'x'], 5))).toEqual({ a: { x: 5 }, z: 2 })
    expect(parse(setPath('a:\n  - 1\nz: 2\n', ['a', 'x'], 5))).toEqual({ a: { x: 5 }, z: 2 })
  })

  test('unsetting inside a flow map keeps its siblings, and drops it when emptied', () => {
    const src = 'a: 1\nhost: { default: t, other: 1 }\n'
    expect(parse(unsetPath(src, ['host', 'default']))).toEqual({ a: 1, host: { other: 1 } })
    expect(parse(unsetPath('a: 1\nhost: { default: t }\n', ['host', 'default']))).toEqual({
      a: 1,
    })
  })

  test('a nested edit of a file that does not parse throws', () => {
    expect(() => setPath('a: [\n', ['a', 'x'], 1)).toThrow(/YAML parse error/)
    expect(() => unsetPath('a: [\n', ['a', 'x'])).toThrow(/YAML parse error/)
  })
})

describe('merge-key anchors (`<<: *anchor`)', () => {
  // A nested edit dedents the parent's lines into a standalone sub-document
  // (`spliceBlock`), edits it, then re-indents the result. When the
  // sub-document merges in an anchor defined outside the cut-out block, the
  // block can no longer resolve it. `edit` checks for this first and throws an
  // `Error` that names the anchor, instead of the YAML library's parse error
  // or a `ReferenceError` from `doc.toJS()`. Nothing has been spliced yet, so
  // the source text is never changed.
  const EXTERNAL_ANCHOR = `defaults: &defaults
  a: 1
service:
  <<: *defaults
  mode: fast
`

  test('an alias whose anchor is defined outside the edited block throws a clear error', () => {
    expect(() => setPath(EXTERNAL_ANCHOR, ['service', 'mode'], 'slow')).toThrow(
      /'<<: \*defaults' inside it refers to an anchor defined outside that block/,
    )
  })

  test('the same holds for unsetPath, and the source is left untouched', () => {
    expect(() => unsetPath(EXTERNAL_ANCHOR, ['service', 'mode'])).toThrow(
      /'<<: \*defaults' inside it refers to an anchor defined outside that block/,
    )
  })

  test('an edit that removes an anchor used elsewhere throws, as a top-level one does', () => {
    const src = 'a:\n  x: &k 1\n  y: 2\nb: *k\n'
    expect(() => setPath(src, ['a', 'x'], 2)).toThrow(/removes the anchor '&k'/)
    expect(() => unsetPath(src, ['a', 'x'])).toThrow(/removes the anchor '&k'/)
    expect(setPath(src, ['a', 'y'], 3)).toBe(src.replace('y: 2', 'y: 3'))
    expect(rewriteMigrated(src, { a: { x: 2, y: 2 }, b: 1 }).rewrite).toBe('reserialized')
  })

  test('an edit inside an anchored block goes through, and so does one beside a dangling alias', () => {
    const anchored = 'base: &b\n  t: 1\n  u: 1\nuse:\n  <<: *b\n'
    expect(setPath(anchored, ['base', 't'], 2)).toBe(anchored.replace('t: 1', 't: 2'))
    expect(unsetPath(anchored, ['base', 't'])).toBe(anchored.replace('  t: 1\n', ''))
    const dangling = 'a:\n  y: 2\nb: *nope\n'
    expect(setPath(dangling, ['a', 'y'], 3)).toBe(dangling.replace('y: 2', 'y: 3'))
    const both = 'a:\n  x: &k 1\n  y: 2\nb: *k\nc: *nope\n'
    expect(() => setPath(both, ['a', 'x'], 5)).toThrow(/removes the anchor '&k'/)
  })

  test('a flow section re-rendered in place may write its alias out as the value', () => {
    const src = 'top:\n  k: &k 1\n  a: {x: *k, y: 1}\n'
    expect(parse(setPath(src, ['top', 'a', 'y'], 2))).toEqual({ top: { k: 1, a: { x: 1, y: 2 } } })
    const alias = 'top:\n  k: &k\n    x: 1\n    y: 1\n  a: *k\n'
    expect(parse(unsetPath(alias, ['top', 'a', 'y']))).toEqual({
      top: { k: { x: 1, y: 1 }, a: { x: 1 } },
    })
  })

  test('setting a key to the value its alias already gives it changes nothing', () => {
    const scalar = 'a:\n  m: &m 1\n  e: *m\n'
    expect(setPath(scalar, ['a', 'e'], 1)).toBe(scalar)
    const map = 'b:\n  t: &m\n    r: 1\n  e: *m\n'
    expect(setPath(map, ['b', 'e'], { r: 1 })).toBe(map)
    expect(setPath(map, ['b', 'e', 'r'], 1)).toBe(map)
    expect(parse(setPath(map, ['b', 'e', 'r'], 2))).toEqual({ b: { t: { r: 1 }, e: { r: 2 } } })
  })

  test('a key the edit cannot find is refused, not reported as removed', () => {
    const src = 'b:\n  n: &k 1\n  true: *k\n'
    expect(() => unsetPath(src, ['b', 'true'])).toThrow(/does not read back as given/)
    expect(rewriteMigrated(src, { b: { n: 1 } }).rewrite).toBe('reserialized')
  })

  test('an edit that would point an alias at another anchor throws', () => {
    const shadowed = 'p: &k 0\na:\n  x: &k 1\n  y: 2\nb: *k\n'
    expect(() => setPath(shadowed, ['a', 'x'], 5)).toThrow(/would change 'b' as well/)
    expect(setPath(shadowed, ['a', 'y'], 5)).toBe(shadowed.replace('y: 2', 'y: 5'))
  })

  test('a file with more aliases than yaml resolves still takes a nested edit', () => {
    const uses = Array.from({ length: 120 }, (_, i) => `  k${i}: *v\n`).join('')
    const src = `base: &v 1\nsec:\n  x: 1\n  t: |\n    a\n  n: 1\n      \nother:\n${uses}`
    expect(setPath(src, ['sec', 'x'], 2)).toBe(src.replace('x: 1', 'x: 2'))
    expect(() => unsetPath(src, ['sec', 'n'])).toThrow(/would change 'sec.t' as well/)
  })

  test('an anchor defined and merged entirely within the edited block round-trips', () => {
    // Both `&features` and `<<: *features` are inside `service` here, so
    // `service` can be edited on its own. No error, and the merge key is kept
    // byte for byte.
    const src = `service:
  features: &features
    alpha: true
  extra:
    <<: *features
    x: 1
`
    expect(setPath(src, ['service', 'features', 'alpha'], false)).toBe(
      src.replace('alpha: true', 'alpha: false'),
    )
  })
})

describe('reconcileYaml', () => {
  const MACHINE = `# Machine config.

dirs:
  - ~/dev   # main
agent:
  claude:
    command: claude  # the CLI
  codex:
    command: codex
trust:
  owners: [me]   # only me
`
  const AGENT = { claude: { command: 'claude' }, codex: { command: 'codex' } }

  test('a renamed key: the rest of the file keeps every byte, comments included', () => {
    const out = reconcileYaml(MACHINE, {
      repos: ['~/dev'],
      agent: AGENT,
      trust: { owners: ['me'] },
      version: 2,
    })
    expect(out).toBe(
      MACHINE.replace('dirs:\n  - ~/dev   # main\n', '') + 'repos:\n  - ~/dev\nversion: 2\n',
    )
  })

  test('a nested move edits inside its parent and keeps the sibling block', () => {
    const out = reconcileYaml(MACHINE, {
      dirs: ['~/dev'],
      agent: { codex: { command: 'codex' } },
      agents: { claude: { command: 'claude' } },
      trust: { owners: ['me'] },
    })
    expect(out).toBe(
      MACHINE.replace('  claude:\n    command: claude  # the CLI\n', '') +
        'agents:\n  claude:\n    command: claude\n',
    )
  })

  test('a key replaced by a sibling keeps its parent in place', () => {
    const src = 'a:   # the a block\n  old: 1\nz: 2\n'
    expect(reconcileYaml(src, { a: { new: 1 }, z: 2 })).toBe('a:   # the a block\n  new: 1\nz: 2\n')
  })

  test('a mapping emptied on purpose stays as {}', () => {
    expect(reconcileYaml('a:\n  b: 1\nc: 2\n', { a: {}, c: 2 })).toBe('a: {}\nc: 2\n')
  })

  test('a changed list is replaced whole; an unchanged one is not touched', () => {
    const out = reconcileYaml(MACHINE, {
      dirs: ['~/dev'],
      agent: AGENT,
      trust: { owners: ['me', 'you'] },
    })
    expect(out).toBe(
      MACHINE.replace(
        '  owners: [me]   # only me\n',
        '  owners:   # only me\n    - me\n    - you\n',
      ),
    )
  })

  test('no difference gives the text back unchanged; undefined counts as absent', () => {
    const same = { dirs: ['~/dev'], agent: AGENT, trust: { owners: ['me'] }, gone: undefined }
    expect(reconcileYaml(MACHINE, same)).toBe(MACHINE)
  })

  test('strings that would read as other types are quoted, so they read back the same', () => {
    expect(reconcileYaml('a: 1\n', { a: '1', b: 'true', c: null, d: '' })).toBe(
      'a: "1"\nb: "true"\nc: null\nd: ""\n',
    )
  })

  test('an empty or comment-only document gains the keys', () => {
    expect(reconcileYaml('', { a: 1 })).toBe('a: 1\n')
    expect(reconcileYaml('# head\n', { a: { b: 'x' } })).toBe('# head\na:\n  b: x\n')
  })

  test('every key removed leaves the comments that stood apart', () => {
    expect(reconcileYaml('# head\n\na: 1\n', {})).toBe('# head\n\n')
  })

  test('a document that is not a mapping, or does not parse, throws', () => {
    expect(() => reconcileYaml('- a\n', { a: 1 })).toThrow(/not a mapping/)
    expect(() => reconcileYaml('a: [\n', { a: 1 })).toThrow()
  })

  test('an edit that cannot be made throws, naming why', () => {
    const src = 'defaults: &d\n  a: 1\nservice:\n  <<: *d\n  mode: fast\n'
    expect(() =>
      reconcileYaml(src, { defaults: { a: 1 }, service: { '<<': { a: 1 }, mode: 'slow' } }),
    ).toThrow(/anchor defined outside that block/)
  })
})

describe('rewriteMigrated', () => {
  test('edits when it can', () => {
    expect(rewriteMigrated('# keep\na: 1\n', { a: 2 })).toEqual({
      text: '# keep\na: 2\n',
      rewrite: 'edited',
    })
  })

  test('renders the document again when the edit cannot be made', () => {
    const src = '# lost\ndefaults: &d\n  a: 1\nservice:\n  <<: *d\n  mode: fast\n'
    const target = { defaults: { a: 1 }, service: { '<<': { a: 1 }, mode: 'slow' } }
    const out = rewriteMigrated(src, target)
    expect(out.rewrite).toBe('reserialized')
    expect(out.text).not.toContain('# lost')
    expect(parse(out.text)).toEqual(target)
  })

  test('renders the document again when yaml-splice refuses the edit', () => {
    // yaml-splice matches keys case-insensitively, so editing `a` beside `A` is ambiguous.
    const out = rewriteMigrated('# lost\nA: 1\na: 2\n', { A: 1, a: 3 })
    expect(out.rewrite).toBe('reserialized')
    expect(parse(out.text)).toEqual({ A: 1, a: 3 })
  })

  test('renders the document again when a section uses an anchor name before and after redefining it', () => {
    const src = 'k: &m 1\na:\n  x:\n    p: *m\n    q: &m 2\n  y: {z: 0}\n'
    const target = { k: 1, a: { x: { p: 1, q: 2 }, y: { z: 1 } } }
    expect(() => reconcileYaml(src, target)).toThrow(/cannot render 'y' again/)
    const { text, rewrite } = rewriteMigrated(src, target)
    expect(rewrite).toBe('reserialized')
    expect(parse(text)).toEqual(target)
  })

  test('any other error is thrown, not hidden behind a re-render', () => {
    // A step that leaves a value no JSON-shaped target can hold is a bug in the step.
    expect(() => rewriteMigrated('# keep\na: 1\n', { a: 2n })).toThrow(TypeError)
  })
})
