// The first release of a crate. cargo and gh are stand-ins on the PATH, origin
// is a local repository and fetch is stubbed, so nothing reaches crates.io or
// GitHub.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, test, vi } from 'vitest'

import {
  addTrustedPublisher,
  cratesIoToken,
  firstRelease,
  releaseNotes,
  retryTime,
  withoutHold,
} from '@osdlc/package-checks'

const realFetch = globalThis.fetch
const env = { ...process.env }
let dir = ''
let out = ''

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'first-release-')))
  out = ''
  const record = (...a: unknown[]) => void (out += `${a.join(' ')}\n`)
  vi.spyOn(console, 'log').mockImplementation(record)
  vi.spyOn(console, 'error').mockImplementation(record)
})
afterEach(() => {
  vi.restoreAllMocks()
  globalThis.fetch = realFetch
  process.env = { ...env }
  rmSync(dir, { recursive: true, force: true })
})

test('withoutHold drops only the package table publish = false', () => {
  assert.equal(
    withoutHold(
      '[package]\nname = "x"\npublish = false # held\n\n[package.metadata.y]\npublish = false\n',
    ),
    '[package]\nname = "x"\n\n[package.metadata.y]\npublish = false\n',
  )
  assert.equal(withoutHold('[package]\npublish = ["a"]\n'), '[package]\npublish = ["a"]\n')
})

test('the notes are the section of the version, or the unreleased one', () => {
  const log =
    '# Changelog\n\n## [Unreleased]\n\nnew\n\n## [0.1.0] - 2026-12-20\n\n### Added\n\n- x\n'
  assert.equal(releaseNotes(log, '0.1.0'), '### Added\n\n- x')
  assert.equal(releaseNotes(log, '0.2.0'), 'new')
  assert.equal(releaseNotes('# Changelog\n', '0.2.0'), '')
})

test('a heading inside a code block neither ends the notes nor starts a section', () => {
  const notes = '- A template:\n\n```md\n## [0.2.0] - date\n\ntext\n```\n\n- Last entry.'
  const log = `# Changelog\n\n## [Unreleased]\n\nnew\n\n## [0.1.0]\n\n${notes}\n\n## [0.0.1]\n\nold\n`
  assert.equal(releaseNotes(log, '0.1.0'), notes)
  assert.equal(releaseNotes(log, '0.2.0'), 'new')
  assert.equal(releaseNotes(log, '0.0.1'), 'old')
  assert.equal(releaseNotes(log.replaceAll('\n', '\r\n'), '0.1.0'), notes, 'CRLF line ends')
})

test('only the rate limit gives a retry time, ten minutes on when it names none', () => {
  const now = new Date('2026-12-23T01:00:00Z')
  assert.equal(retryTime('error: failed to verify', now), null)
  assert.equal(
    retryTime('You have published too many new crates', now)?.toISOString(),
    '2026-12-23T01:10:05.000Z',
  )
})

test('the token is the environment one, else the one cargo login stored', () => {
  assert.equal(cratesIoToken({ CARGO_HOME: dir }), null)
  writeFileSync(join(dir, 'credentials.toml'), '[registry]\ntoken = "stored"\n')
  assert.equal(cratesIoToken({ CARGO_HOME: dir }), 'stored')
  assert.equal(cratesIoToken({ CARGO_HOME: dir, CARGO_REGISTRY_TOKEN: 'env' }), 'env')
})

const publisher = {
  crate: 'demo',
  repository_owner: 'acme',
  repository_name: 'repo',
  workflow_filename: 'release-plz.yml',
  environment: 'crates-io',
}

test('a crate that has the trusted publisher is left as it is', async () => {
  const methods: string[] = []
  const answer = (configs: object[]) => {
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      methods.push(init.method!)
      return Response.json({ github_configs: configs })
    }) as typeof fetch
  }
  answer([{ ...publisher, repository_owner: 'Acme' }])
  assert.equal(await addTrustedPublisher(publisher, 't'), false)
  answer([{ ...publisher, environment: null }])
  assert.equal(await addTrustedPublisher(publisher, 't'), true)
  assert.deepEqual(methods, ['GET', 'GET', 'POST'])
})

test('a refusal carries the reason crates.io gives', async () => {
  globalThis.fetch = (async () =>
    Response.json({ errors: [{ detail: 'no such scope' }] }, { status: 403 })) as typeof fetch
  await assert.rejects(addTrustedPublisher(publisher, 't'), /answered 403: no such scope/)
})

// The stand-ins are scripts with a `#!` line, which Windows does not run.
describe.skipIf(process.platform === 'win32')('firstRelease', () => {
  const root = () => join(dir, 'repo')
  const calls = () =>
    existsSync(join(dir, 'calls'))
      ? readFileSync(join(dir, 'calls'), 'utf8').trimEnd().split('\n')
      : []
  const git = (...argv: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...argv], {
      cwd: root(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()

  /** A repository with two held crates, `demo` and `extra`; `demo` depends on `extra`. */
  beforeEach(() => {
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root(), path)), { recursive: true })
      writeFileSync(join(root(), path), text)
    }
    write('packages/rust/Cargo.toml', '[workspace]\nmembers = ["demo", "extra"]\n')
    write(
      'packages/rust/release-plz.toml',
      '[[package]]\nname = "demo"\npublish = false\nrelease = false\n',
    )
    for (const name of ['demo', 'extra']) {
      const at = `packages/rust/${name}`
      write(
        `${at}/Cargo.toml`,
        `[package]
name = "${name}"
version = "0.1.0"
publish = false
edition.workspace = true
rust-version.workspace = true
license.workspace = true
repository.workspace = true
description = "d"
readme = "README.md"
keywords = ["k"]
categories = ["c"]
include = ["src/**/*.rs", "README.md", "CHANGELOG.md", "LICENSE-MIT", "LICENSE-APACHE"]
[lints]
workspace = true
`,
      )
      write(
        `${at}/README.md`,
        `# ${name}\n\n## Install\n\n    cargo add ${name}\n\n## License\n\nMIT or Apache-2.0\n`,
      )
      write(`${at}/CHANGELOG.md`, '# Changelog\n\n## [0.1.0]\n\nFirst.\n')
      for (const f of ['LICENSE-MIT', 'LICENSE-APACHE', 'src/lib.rs', 'examples/e.rs'])
        write(`${at}/${f}`, '')
    }
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    execFileSync('git', ['clone', '-q', '--bare', root(), join(dir, 'origin.git')])
    git('remote', 'add', 'origin', join(dir, 'origin.git'))

    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const program = (name: string, body: string) => {
      const file = join(bin, name)
      writeFileSync(
        file,
        `#!${process.execPath}
const fs = require('node:fs')
const argv = process.argv.slice(2)
const log = (s) => fs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, s + '\\n')
${body}`,
      )
      chmodSync(file, 0o755)
    }
    program(
      'cargo',
      `const { join } = require('node:path')
if (argv[0] === 'metadata') {
  const pkg = (name, dependencies) => ({
    id: name, name, version: '0.1.0', dependencies,
    publish: JSON.parse(process.env.CARGO_PUBLISH || '[]'),
    manifest_path: join(process.cwd(), name, 'Cargo.toml'),
    repository: 'https://github.com/acme/repo',
  })
  console.log(JSON.stringify({
    workspace_root: process.cwd(), workspace_members: ['demo', 'extra'],
    packages: [pkg('demo', [{ name: 'extra', kind: null, req: '^0.1.0', path: '/x' }]), pkg('extra', [])],
  }))
} else {
  const held = argv.filter((a, i) => argv[i - 1] === '--package'
    && fs.readFileSync(a + '/Cargo.toml', 'utf8').includes('publish = false'))
  log('cargo ' + argv.join(' ') + held.map((h) => ' (' + h + ' held)').join(''))
  const limited = ${JSON.stringify(join(dir, 'limited'))}
  if (process.env.CARGO_LIMITED && !fs.existsSync(limited)) {
    fs.writeFileSync(limited, '')
    console.error('    Uploaded extra v0.1.0 to registry crates-io')
    console.error('error: status 429 Too Many Requests: You have published too many new crates in a short period of time. Please try again after Wed, 23 Dec 2026 02:00:00 GMT and see x')
    process.exit(101)
  }
  process.exit(process.env.CARGO_FAILS ? 101 : 0)
}`,
    )
    program(
      'gh',
      `if (argv[0] === 'api') { console.log(!process.env.GH_FAILS); process.exit(0) }
log('gh ' + argv.map((a) => a.replace(/\\n/g, ' ')).join(' '))
if (argv[1] === 'view') process.exit(1)`,
    )
    process.env['PATH'] = `${bin}${delimiter}${env['PATH']}`
    process.env['CARGO_HOME'] = dir
    process.env['CARGO_REGISTRY_TOKEN'] = 'secret'
  })

  /** Answers the index with `published` (crate to versions) and records the publishers added. */
  function cratesIo(published: Record<string, string[]>, configsStatus = 200): object[] {
    const added: object[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.startsWith('https://index.crates.io/')) {
        const versions = published[url.slice(url.lastIndexOf('/') + 1)]
        if (versions === undefined) return new Response(null, { status: 404 })
        return new Response(versions.map((vers) => JSON.stringify({ vers })).join('\n'))
      }
      assert.match(url, /^https:\/\/crates\.io\/api\/v1\/trusted_publishing\/github_configs/)
      assert.equal(new Headers(init?.headers).get('authorization'), 'secret')
      if (url.endsWith('?user_id=0'))
        return Response.json(
          { errors: [{ detail: 'this action requires authentication as the specified user' }] },
          { status: 403 },
        )
      if (configsStatus !== 200)
        return Response.json({ errors: [{ detail: 'wrong scope' }] }, { status: configsStatus })
      if (init?.method === 'POST') added.push(JSON.parse(String(init.body)).github_config)
      return Response.json({ github_configs: [] })
    }) as typeof fetch
    return added
  }

  /** The worktree is gone and the checkout is as it was. */
  function assertClean() {
    assert.equal(git('worktree', 'list').split('\n').length, 1)
    assert.equal(git('status', '--porcelain'), '')
  }

  test('publishes the held crates together, then adds the publisher, tag and release', async () => {
    const added = cratesIo({})
    const code = await firstRelease(['demo', 'packages/rust/extra'], { root: root(), yes: true })
    assert.equal(code, 0, out)
    const sha = git('rev-parse', 'HEAD')
    assert.deepEqual(calls(), [
      'cargo publish --registry crates-io --locked --allow-dirty --package demo --package extra',
      'gh release view demo/v0.1.0 --repo acme/repo',
      `gh release create demo/v0.1.0 --repo acme/repo --target ${sha} --title demo v0.1.0 --notes First.`,
      'gh release view extra/v0.1.0 --repo acme/repo',
      `gh release create extra/v0.1.0 --repo acme/repo --target ${sha} --title extra v0.1.0 --notes First.`,
    ])
    assert.deepEqual(added, [publisher, { ...publisher, crate: 'extra' }])
    assert.match(
      out,
      /demo: in its Cargo\.toml and release-plz\.toml\n {2}extra: in its Cargo\.toml/,
    )
    assertClean()
  })

  test('a dry run needs no token or gh login and changes nothing', async () => {
    const added = cratesIo({ extra: ['0.1.0'] })
    delete process.env['CARGO_REGISTRY_TOKEN']
    process.env['GH_FAILS'] = '1'
    assert.equal(await firstRelease(['demo'], { root: root(), dryRun: true }), 0, out)
    assert.deepEqual(calls(), [
      'cargo publish --registry crates-io --locked --allow-dirty --package demo --dry-run',
    ])
    assert.match(out, /MISSING {2}crates\.io: no token/)
    assert.deepEqual(added, [])
    assertClean()
  })

  test('a crate for another registry is refused before anything is published', async () => {
    const added = cratesIo({})
    process.env['CARGO_PUBLISH'] = '["internal"]'
    await assert.rejects(firstRelease(['demo', 'extra'], { root: root(), yes: true }), {
      message: ['demo', 'extra']
        .map(
          (n) =>
            `${n}: \`publish\` allows only internal. Only a crate for crates.io is released here`,
        )
        .join('\n'),
    })
    assert.deepEqual(calls(), [])
    assert.deepEqual(added, [])
    assertClean()

    process.env['CARGO_PUBLISH'] = '["internal", "crates-io"]'
    assert.equal(await firstRelease(['extra'], { root: root(), yes: true }), 0, out)
  })

  test('a failed publish stops before the publisher and the release', async () => {
    const added = cratesIo({})
    process.env['CARGO_FAILS'] = '1'
    assert.equal(await firstRelease(['extra'], { root: root(), yes: true }), 1)
    assert.deepEqual(calls(), [
      'cargo publish --registry crates-io --locked --allow-dirty --package extra',
    ])
    assert.deepEqual(added, [])
    assertClean()
  })

  test('at the crates.io limit it finishes what went up, waits and publishes the rest', async () => {
    const added = cratesIo({})
    process.env['CARGO_LIMITED'] = '1'
    const waits: string[] = []
    const wait = async (until: Date) => {
      waits.push(until.toISOString())
      assert.equal(added.length, 1, 'extra is set up before the wait')
      return true
    }
    assert.equal(await firstRelease(['demo', 'extra'], { root: root(), yes: true, wait }), 0, out)
    assert.deepEqual(waits, ['2026-12-23T02:00:05.000Z'])
    assert.deepEqual(
      calls().filter((c) => c.startsWith('cargo')),
      [
        'cargo publish --registry crates-io --locked --allow-dirty --package demo --package extra',
        'cargo publish --registry crates-io --locked --allow-dirty --no-verify --package demo',
      ],
    )
    assert.equal(calls().filter((c) => c.startsWith('gh release create')).length, 2)
    assertClean()
  })

  test('stopping the wait publishes nothing more', async () => {
    cratesIo({})
    process.env['CARGO_LIMITED'] = '1'
    const wait = async () => false
    assert.equal(await firstRelease(['demo', 'extra'], { root: root(), yes: true, wait }), 1)
    assert.match(out, /Stopped\. Not published: demo\./)
    assertClean()
  })

  test('a crate already published is not published again; the rest is still done', async () => {
    const added = cratesIo({ extra: ['0.1.0'] })
    // The released commit and notes come from the published file.
    const inner = join(dir, 'extra-0.1.0')
    mkdirSync(inner)
    writeFileSync(join(inner, '.cargo_vcs_info.json'), '{"git":{"sha1":"abc"}}')
    writeFileSync(join(inner, 'CHANGELOG.md'), '# Changelog\n\n## [0.1.0]\n\nOld.\n')
    execFileSync('tar', ['-czf', 'x.crate', 'extra-0.1.0'], { cwd: dir })
    const api = globalThis.fetch
    globalThis.fetch = (async (url: string, init?: RequestInit) =>
      url === 'https://static.crates.io/crates/extra/extra-0.1.0.crate'
        ? new Response(readFileSync(join(dir, 'x.crate')))
        : api(url, init)) as typeof fetch
    assert.equal(await firstRelease(['extra'], { root: root() }), 0, out)
    assert.deepEqual(calls(), [
      'gh release view extra/v0.1.0 --repo acme/repo',
      'gh release create extra/v0.1.0 --repo acme/repo --target abc --title extra v0.1.0 --notes Old.',
    ])
    assert.equal(added.length, 1)
  })

  test('a refused publisher fails the run says what it needs, and makes no tag', async () => {
    cratesIo({}, 403)
    assert.equal(await firstRelease(['extra'], { root: root(), yes: true }), 1)
    assert.match(out, /wrong scope\n.*finish extra\. It needs repository acme\/repo/)
    assert.equal(calls().length, 1)
  })

  test('refuses before publishing what cannot be a first release', async () => {
    const run = (names: string[]) => firstRelease(names, { root: root(), yes: true })
    cratesIo({})
    await assert.rejects(run(['nope']), /nope: no such crate/)
    await assert.rejects(run(['demo']), /demo: needs extra, which is not on crates\.io/)
    cratesIo({ extra: ['0.0.9'] })
    await assert.rejects(run(['extra']), /already on crates\.io, without 0\.1\.0/)
    cratesIo({})
    process.env['GH_FAILS'] = '1'
    delete process.env['CARGO_REGISTRY_TOKEN']
    // Both missing logins are named at once.
    await assert.rejects(
      run(['extra']),
      /^Error: Nothing was published\.\nMISSING {2}crates\.io: no token.*\nMISSING {2}GitHub: .*not an admin of acme\/repo/,
    )
    assert.deepEqual(calls(), [])
    assertClean()
  })

  test('without a terminal it does not publish unless --yes is given', async () => {
    cratesIo({})
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    try {
      await assert.rejects(firstRelease(['extra'], { root: root() }), /pass --yes/)
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
      else Reflect.deleteProperty(process.stdin, 'isTTY')
    }
    assert.deepEqual(calls(), [])
    assertClean()
  })
})
