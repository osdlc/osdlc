import { strict as assert } from 'node:assert'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'

import { test } from 'vitest'

import { checkRepo, regenerate } from '@osdlc/conformance-suites'

import { FAMILY, inRepo, repo, SUITE, type Put } from './_fixture.ts'

test('a conforming repository has no problems', () => {
  assert.deepEqual(repo(), [])
})

test('a changeset on the TypeScript package levels a family that differs now', () => {
  const behind = (put: Put) =>
    put('packages/rust/dirs/Cargo.toml', '[package]\nname = "dirs"\nversion = "0.3.0"\n')
  assert.equal(repo(behind).length, 1)
  assert.deepEqual(
    repo((put) => {
      behind(put)
      put('.changeset/dirs.md', "---\n'@x/dirs': minor\n---\n\nNotes.\n")
    }),
    [],
  )
})

test('a repository check rejects what it cannot model', () => {
  const behind = (put: Put) =>
    put('packages/rust/dirs/Cargo.toml', '[package]\nname = "dirs"\nversion = "0.3.0"\n')
  assert.deepEqual(
    repo((put) => put('.changeset/bad.md', "---\n'@x/dirs': sideways\n---\n")),
    ['.changeset/bad.md: cannot parse the frontmatter line "\'@x/dirs\': sideways"'],
  )
  assert.deepEqual(
    repo((put) => put('.changeset/pre.json', '{}')),
    ['.changeset/pre.json exists (pre mode); the version check does not support it'],
  )
  assert.deepEqual(
    repo((put) => {
      put(
        'packages/ts/dirs/package.json',
        JSON.stringify({ name: '@x/dirs', version: '0.2.0-beta.1' }),
      )
      put('.changeset/dirs.md', "---\n'@x/dirs': minor\n---\n")
    }),
    ['dirs: 0.2.0-beta.1: prerelease versions are not supported by this check'],
  )
  // a changeset naming an unrelated package changes nothing
  assert.deepEqual(
    repo((put) => {
      behind(put)
      put('.changeset/other.md', "---\n'@x/other': minor\n---\n")
    }),
    [
      'dirs: implementations do not share major.minor: packages/ts/dirs 0.2.3, packages/rust/dirs 0.3.0',
    ],
  )
  // a none bump is accepted and releases nothing; README.md is not a changeset; a Rust crate is not versioned by changesets
  assert.equal(
    repo((put) => {
      behind(put)
      put('.changeset/n.md', "---\n'@x/dirs': none\n---\n")
    }).length,
    1,
  )
  assert.deepEqual(
    repo((put) => put('.changeset/README.md', '# Changesets\n\nno frontmatter here\n')),
    [],
  )
  assert.equal(
    repo((put) => {
      put('packages/ts/dirs/package.json', JSON.stringify({ name: '@x/dirs', version: '0.3.0' }))
      put('.changeset/crate.md', "---\n'dirs': minor\n---\n")
    }).length,
    1,
  )
  assert.match(
    repo((put) => put('.changeset/x.md', 'no frontmatter\n'))[0]!,
    /^\.changeset\/x\.md: no frontmatter/,
  )
  // a patch does not level a family that differs by minor; major on 0.x goes to 1.0.0
  const named = (bump: string) => (put: Put) => {
    behind(put)
    put('.changeset/dirs.md', `---\n'@x/dirs': ${bump}\n---\n`)
  }
  assert.equal(repo(named('patch')).length, 1)
  assert.match(
    repo(named('patch'))[0]!,
    /pending changesets do not level them \(packages\/ts\/dirs 0\.2\.3 -> 0\.2\.4\)/,
  )
  assert.match(repo(named('major'))[0]!, /0\.2\.3 -> 1\.0\.0/)
  // level now, then unlevelled by a changeset
  assert.match(
    repo((put) => {
      put('packages/ts/dirs/package.json', JSON.stringify({ name: '@x/dirs', version: '0.2.3' }))
      put('.changeset/dirs.md', "---\n'@x/dirs': minor # why\n---\n")
    })[0]!,
    /share major\.minor now, but the pending changesets would push them apart \(packages\/ts\/dirs 0\.2\.3 -> 0\.3\.0\)/,
  )
})

test('a repository check finds an unread suite, an unlisted reader, version drift and a stray fixture read', () => {
  assert.deepEqual(
    repo((put) => {
      put('packages/rust/dirs/tests/c.rs', '// reads nothing')
      put('packages/ts/other/tests/x.test.ts', "'../../../conformance/dirs/suite.json'")
    }),
    [
      'dirs: no test under packages/rust/dirs/tests names a suite file in packages/conformance/dirs/',
      'packages/ts/other: reads the dirs suite but families.json does not list it',
    ],
  )
  assert.deepEqual(
    repo((put) =>
      put('packages/rust/dirs/Cargo.toml', '[package]\nname = "dirs"\nversion = "0.3.0"\n'),
    ),
    [
      'dirs: implementations do not share major.minor: packages/ts/dirs 0.2.3, packages/rust/dirs 0.3.0',
    ],
  )
  assert.deepEqual(
    repo((put) =>
      put('packages/ts/stray/tests/x.test.ts', "'../../../rust/stray/tests/fixtures/parity.json'"),
    ),
    [
      "packages/ts/stray: reads the other language's fixtures; move them to a suite in packages/conformance/",
    ],
  )
})

test('a repository check finds a reader that is missing, an implementation too, or does not read the suite', () => {
  const withReaders = (readers: unknown[]) => (put: Put) =>
    put('packages/conformance/families.json', JSON.stringify({ dirs: { ...FAMILY, readers } }))
  const view = { language: 'ts', dir: 'packages/ts/view', name: '@x/view' }
  assert.deepEqual(repo(withReaders([view])), ['dirs: packages/ts/view does not exist'])
  assert.deepEqual(
    repo((put) => {
      withReaders([view])(put)
      put('packages/ts/view/tests/x.test.ts', 'nothing here')
    }),
    ['dirs: no test under packages/ts/view/tests names a suite file in packages/conformance/dirs/'],
  )
  assert.deepEqual(
    repo((put) => {
      withReaders([view])(put)
      put('packages/ts/view/tests/x.test.ts', "'../../../conformance/dirs/suite.json'")
    }),
    [],
  )
  assert.deepEqual(repo(withReaders([FAMILY.implementations[0]])), [
    'dirs: packages/ts/dirs is both an implementation and a reader',
  ])
})

test('a family with one implementation needs a SPEC.md', () => {
  const one = (put: Put) => {
    put(
      'packages/conformance/families.json',
      JSON.stringify({ dirs: { ...FAMILY, implementations: FAMILY.implementations.slice(0, 1) } }),
    )
    put('packages/rust/dirs/tests/c.rs', '// reads nothing')
    // The fixture's Rust twin stays on disk; registering half a pair needs an exemption.
    put(
      'packages/conformance/config.json',
      JSON.stringify({ noSuiteYet: { dirs: 'the Rust twin has no suite runner yet' } }),
    )
  }
  assert.deepEqual(repo(one), [
    'dirs: a family with one implementation states its format in packages/conformance/dirs/SPEC.md',
  ])
  assert.deepEqual(
    repo((put) => {
      one(put)
      put('packages/conformance/dirs/SPEC.md', '# dirs\n')
    }),
    [],
  )
})

test('config.json moves the library roots and lists the exemptions', () => {
  const moved = {
    ...FAMILY,
    implementations: FAMILY.implementations.map((i) => ({
      ...i,
      dir: i.dir.replace('packages/', 'libs/'),
    })),
  }
  assert.deepEqual(
    repo((put) => {
      put('packages/conformance/families.json', JSON.stringify({ dirs: moved }))
      put(
        'packages/conformance/config.json',
        JSON.stringify({ libraries: { ts: 'libs/ts', rust: 'libs/rust' } }),
      )
      put('libs/ts/dirs/package.json', JSON.stringify({ name: '@x/dirs', version: '0.2.3' }))
      put(
        'libs/ts/dirs/tests/c.test.ts',
        "readSuite('../../../packages/conformance/dirs/suite.json')",
      )
      put('libs/rust/dirs/Cargo.toml', '[package]\nname = "dirs"\nversion = "0.2.0"\n')
      put(
        'libs/rust/dirs/tests/c.rs',
        'include_str!("../../../packages/conformance/dirs/suite.json")',
      )
    }),
    [],
  )
  const stray = (put: Put) =>
    put('packages/ts/stray/tests/x.test.ts', "'../../../rust/stray/tests/fixtures/parity.json'")
  assert.deepEqual(
    repo((put) => {
      stray(put)
      put('packages/conformance/config.json', JSON.stringify({ unmigrated: ['packages/ts/stray'] }))
    }),
    [],
  )
  assert.deepEqual(
    repo((put) => {
      stray(put)
      put(
        'packages/conformance/config.json',
        JSON.stringify({ skipScan: { 'packages/ts/stray': 'its tests hold paths as data' } }),
      )
    }),
    [],
  )
  assert.deepEqual(
    repo((put) =>
      put('packages/conformance/config.json', JSON.stringify({ unmigrated: ['packages/ts/dirs'] })),
    ),
    ["packages/ts/dirs: listed in unmigrated but reads no other language's fixtures; remove it"],
  )
  assert.deepEqual(
    repo((put) =>
      put('packages/conformance/config.json', JSON.stringify({ catchingUp: { other: 'later' } })),
    ),
    ['config.json: catchingUp names other, which families.json does not list'],
  )
  assert.deepEqual(
    repo((put) =>
      put(
        'packages/conformance/config.json',
        JSON.stringify({ skipScan: { 'packages/ts/gone': 'x' } }),
      ),
    ),
    ['config.json: skipScan names packages/ts/gone, which is not a library'],
  )
  assert.deepEqual(
    repo((put) =>
      put('packages/conformance/config.json', JSON.stringify({ unmigrated: ['packages/ts/gone'] })),
    ),
    ['config.json: unmigrated names packages/ts/gone, which is not a library'],
  )
})

test('a config.json it cannot read stops the check', () => {
  assert.deepEqual(
    repo((put) => put('packages/conformance/config.json', JSON.stringify({ catchingup: {} }))),
    ['config.json: unknown keys catchingup'],
  )
  assert.deepEqual(
    repo((put) => put('packages/conformance/config.json', JSON.stringify({ skipScan: { a: '' } }))),
    ['config.json: skipScan maps a library directory to a reason'],
  )
  assert.deepEqual(
    repo((put) =>
      put('packages/conformance/config.json', JSON.stringify({ libraries: { go: 'x' } })),
    ),
    ['config.json: libraries maps ts and rust to a directory'],
  )
  for (const libraries of [{ ts: 'packages' }, { rust: 'packages/ts/' }]) {
    assert.deepEqual(
      repo((put) => put('packages/conformance/config.json', JSON.stringify({ libraries }))),
      ['config.json: libraries.ts and libraries.rust are separate directories'],
    )
  }
  assert.deepEqual(
    repo((put) =>
      put(
        'packages/conformance/config.json',
        JSON.stringify({ libraries: { ts: 'ts/libs', rust: 'rust/libs' } }),
      ),
    ),
    ['config.json: libraries.ts and libraries.rust end in different folder names'],
  )
  assert.match(repo((put) => put('packages/conformance/config.json', '{'))[0]!, /^config\.json: /)
})

test('a name in both language roots is a family, unmigrated or exempt', () => {
  const twin = (put: Put) => {
    put('packages/rust/twin/Cargo.toml', '[package]\nname = "twin"\nversion = "0.1.0"\n')
    put('packages/ts/twin/package.json', JSON.stringify({ name: '@x/twin', version: '0.1.0' }))
  }
  const config = (put: Put, c: unknown) =>
    put('packages/conformance/config.json', JSON.stringify(c))
  assert.deepEqual(repo(twin), [
    'twin: packages/rust/twin and packages/ts/twin are not in families.json; register the family, or list twin in config.json notFamilies or noSuiteYet',
  ])
  for (const key of ['notFamilies', 'noSuiteYet']) {
    assert.deepEqual(
      repo((put) => {
        twin(put)
        config(put, { [key]: { twin: 'a reason' } })
      }),
      [],
    )
  }
  assert.deepEqual(
    repo((put) => {
      twin(put)
      config(put, { unmigrated: ['packages/ts/twin'] })
    }).filter((p) => p.startsWith('twin:')),
    [],
  )
  assert.deepEqual(
    repo((put) => config(put, { noSuiteYet: { dirs: 'later' } })),
    ['dirs: in families.json and in config.json noSuiteYet; remove it from noSuiteYet'],
  )
  assert.deepEqual(
    repo((put) => config(put, { notFamilies: { dirs: 'binding' } })),
    ['dirs: in families.json and in config.json notFamilies; remove it from notFamilies'],
  )
})

test('config.json validates notFamilies and noSuiteYet', () => {
  for (const key of ['notFamilies', 'noSuiteYet']) {
    assert.equal(
      repo((put) => put('packages/conformance/config.json', JSON.stringify({ [key]: { a: '' } })))
        .length,
      1,
    )
  }
})

test('a file it cannot parse is a problem that names the file', () => {
  for (const file of ['packages/conformance/families.json', '.changeset/config.json']) {
    const problems = repo((put) => put(file, '{'))
    assert.equal(problems.length, 1)
    assert.equal(problems[0]!.slice(0, file.length + 2), `${file}: `)
  }
  assert.throws(
    () =>
      inRepo(
        (put) => put('packages/conformance/families.json', '{'),
        (root) => regenerate(root, { run: () => 0, log: () => {} }),
      ),
    /^Error: packages\/conformance\/families\.json: /,
  )
  for (const file of ['packages/ts/dirs/package.json', 'packages/rust/dirs/Cargo.toml']) {
    const problems = repo((put) => put(file, '['))
    assert.equal(problems.length, 1)
    const start = `dirs: ${file}: `
    assert.equal(problems[0]!.slice(0, start.length), start)
  }
})

test('a manifest without a version is one problem, whatever catchingUp says', () => {
  for (const catchingUp of [{}, { dirs: 'later' }]) {
    const config = (put: Put) =>
      put('packages/conformance/config.json', JSON.stringify({ catchingUp }))
    assert.deepEqual(
      repo((put) => {
        config(put)
        put('packages/ts/dirs/package.json', JSON.stringify({ name: '@x/dirs' }))
      }),
      ['dirs: cannot read the version of packages/ts/dirs'],
    )
    assert.deepEqual(
      repo((put) => {
        config(put)
        put('packages/rust/dirs/Cargo.toml', '[package]\nname = "dirs"\n')
      }),
      ['dirs: cannot read the version of packages/rust/dirs'],
    )
  }
})

test('catchingUp may not name a family that is only an inherited key', () => {
  assert.deepEqual(
    repo((put) =>
      put(
        'packages/conformance/config.json',
        JSON.stringify({ catchingUp: { constructor: 'later' } }),
      ),
    ),
    ['config.json: catchingUp names constructor, which families.json does not list'],
  )
})

test('the files Changesets skips in .changeset are not changesets', () => {
  for (const name of ['readme.md', '.draft.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md'])
    assert.deepEqual(
      repo((put) => put(`.changeset/${name}`, 'no frontmatter\n')),
      [],
      name,
    )
})

test('symlinks that lead nowhere or back up do not stop the check', () => {
  const linked = (target: string, at: string) =>
    inRepo(
      () => {},
      (root) => {
        symlinkSync(target, join(root, at))
        return checkRepo(root)
      },
    )
  assert.deepEqual(linked('nowhere', 'packages/ts/dirs/tests/gone'), [])
  assert.deepEqual(linked('self', 'packages/ts/dirs/tests/self'), [])
  assert.deepEqual(linked('.', 'packages/ts/dirs/tests/loop'), [])
  assert.deepEqual(linked('nowhere', 'packages/ts/gone'), [])
  // through a file: ENOTDIR, not ENOENT
  assert.deepEqual(linked('c.test.ts/x', 'packages/ts/dirs/tests/gone'), [])
  assert.deepEqual(linked('dirs/package.json/x', 'packages/ts/gone'), [])
})

test('folders that link to each other are each read once', () => {
  const names = Array.from({ length: 12 }, (_, n) => `d${n}`)
  const problems = inRepo(
    (put) => {
      for (const n of names) put(`packages/ts/dirs/tests/${n}/a.ts`, '')
      put('packages/ts/dirs/tests/c.test.ts', '')
      put('packages/ts/dirs/tests/d11/a.ts', "'../../../../conformance/dirs/suite.json'")
    },
    (root) => {
      const tests = join(root, 'packages/ts/dirs/tests')
      for (const a of names)
        for (const b of names) if (a !== b) symlinkSync(`../${b}`, join(tests, a, `to-${b}`))
      return checkRepo(root)
    },
  )
  assert.deepEqual(problems, [])
})

test('a JavaScript test can name the suite', () => {
  for (const ext of ['js', 'cjs', 'mjs', 'jsx', 'cts', 'mts', 'tsx'])
    assert.deepEqual(
      repo((put) => {
        put('packages/ts/dirs/tests/c.test.ts', '// reads nothing')
        put(`packages/ts/dirs/tests/c.test.${ext}`, "'../../../conformance/dirs/suite.json'")
      }),
      [],
      ext,
    )
})

test('beside a registry at the root, another folder is not taken for a suite', () => {
  const problems = inRepo(
    (put) => {
      put('families.json', JSON.stringify({ dirs: FAMILY }))
      put('dirs/README.md', '# dirs\n')
      put('dirs/suite.json', JSON.stringify(SUITE))
      put(
        'packages/ts/dirs/tests/c.test.ts',
        "'../../../../dirs/suite.json' './fixtures/other.json'",
      )
      put('packages/rust/dirs/tests/c.rs', 'include_str!("../../../../dirs/suite.json")')
    },
    (root) => checkRepo(root, { families: 'families.json' }),
  )
  assert.deepEqual(problems, [])
})
