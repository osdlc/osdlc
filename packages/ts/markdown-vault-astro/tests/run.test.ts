import { afterEach, describe, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ASSET_MANIFEST } from '../src/assets.ts'
import { exportVault, transform } from '../src/run.ts'

test('transform writes the asset manifest the build reads, copied media only', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  mkdirSync(join(vault, '_attachments'), { recursive: true })
  mkdirSync(join(vault, 'media'), { recursive: true })
  writeFileSync(join(vault, '_attachments', 'pic.png'), 'x')
  writeFileSync(join(vault, 'media', 'clip.mp4'), 'x')
  writeFileSync(
    join(vault, 'Notes', 'a.md'),
    '![[pic.png|300]]\n\n![[clip.mp4]]\n\n![[gone.pdf]]\n\n![[Other]]\n',
  )
  const astroRoot = join(root, 'site')
  const config = {
    astroRoot,
    vault,
    assets: { publicDir: 'public/_media', publicBase: '/_media', vaultDir: '_attachments' },
    frontmatterAssets: [],
    collections: [{ name: 'notes', vaultDir: 'Notes', contentDir: 'src/content/notes' }],
    danglingRefPolicy: 'warn' as const,
  }

  transform(config, { dryRun: true })
  assert.ok(!existsSync(join(astroRoot, ASSET_MANIFEST)), 'a dry run writes nothing')

  transform(config)
  assert.deepEqual(JSON.parse(readFileSync(join(astroRoot, ASSET_MANIFEST), 'utf8')), {
    'clip.mp4': 'media/clip.mp4',
    'pic.png': 'pic.png',
  })
  assert.ok(existsSync(join(astroRoot, 'public/_media/media/clip.mp4')))
})

test('transform include: a rejected note is not written and its assets are not copied', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  mkdirSync(join(vault, '_attachments'), { recursive: true })
  for (const f of ['shared.png', 'secret.png', 'cover.png']) {
    writeFileSync(join(vault, '_attachments', f), 'x')
  }
  writeFileSync(join(vault, 'Notes', 'keep.md'), '![[shared.png]]\n')
  writeFileSync(
    join(vault, 'Notes', 'drop.md'),
    '---\ndraft: true\ncover: cover.png\n---\n![[secret.png]] ![[shared.png]] ![[gone.png]]\n',
  )
  const astroRoot = join(root, 'site')
  const seen: string[] = []
  const stats = transform(
    { ...site(vault, astroRoot), frontmatterAssets: ['cover'] },
    {
      include: (collection, rel, text) => {
        seen.push(`${collection}:${rel}`)
        return !text.includes('draft: true')
      },
    },
  )
  assert.deepEqual(seen.sort(), ['notes:drop.md', 'notes:keep.md'])
  assert.equal(stats.files, 1)
  assert.equal(stats.assetsCopied, 1)
  assert.deepEqual(stats.assetsMissing, [])
  assert.ok(existsSync(join(astroRoot, 'src/content/notes/keep.md')))
  assert.ok(!existsSync(join(astroRoot, 'src/content/notes/drop.md')))
  assert.ok(existsSync(join(astroRoot, 'public/_media/shared.png')))
  assert.ok(!existsSync(join(astroRoot, 'public/_media/secret.png')))
  assert.ok(!existsSync(join(astroRoot, 'public/_media/cover.png')))
  assert.deepEqual(JSON.parse(readFileSync(join(astroRoot, ASSET_MANIFEST), 'utf8')), {
    'shared.png': 'shared.png',
  })
})

function site(vault: string, astroRoot: string) {
  return {
    astroRoot,
    vault,
    assets: { publicDir: 'public/_media', publicBase: '/_media', vaultDir: '_attachments' },
    frontmatterAssets: [],
    collections: [{ name: 'notes', vaultDir: 'Notes', contentDir: 'src/content/notes' }],
    danglingRefPolicy: 'warn' as const,
  }
}

test('exportVault copies the media of embeds the transform left as written', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  mkdirSync(join(vault, '_attachments'), { recursive: true })
  mkdirSync(join(vault, 'media'), { recursive: true })
  writeFileSync(join(vault, 'media', 'clip.mp4'), 'x')
  writeFileSync(join(vault, '_attachments', 'pic.png'), 'x')
  writeFileSync(join(vault, '_attachments', 'doc.pdf'), 'x')
  writeFileSync(join(vault, 'Notes', 'a.md'), '![[clip.mp4]]\n\n![[pic.png|300]]\n\n![[doc.pdf]]\n')
  const astroRoot = join(root, 'site')
  transform(site(vault, astroRoot))

  const vault2 = join(root, 'vault2')
  const stats = exportVault(site(vault2, astroRoot))
  assert.equal(stats.assetsCopied, 3)
  assert.deepEqual(stats.assetsMissing, [])
  for (const f of ['media/clip.mp4', 'pic.png', 'doc.pdf']) {
    assert.ok(existsSync(join(vault2, '_attachments', f)), f)
  }
})

test('exportVault brings back the media files of embeds the transform left in place', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  mkdirSync(join(vault, '_attachments'), { recursive: true })
  mkdirSync(join(vault, 'media'), { recursive: true })
  for (const f of ['pic.png', 'big.png', 'doc.pdf'])
    writeFileSync(join(vault, '_attachments', f), f)
  writeFileSync(join(vault, 'media', 'clip.mp4'), 'clip.mp4')
  const note =
    '![[pic.png]]\n\n![[big.png|300]]\n\n![[clip.mp4]]\n\n![[doc.pdf#page=2]]\n\n![[Other]]\n'
  writeFileSync(join(vault, 'Notes', 'a.md'), note)
  const config = {
    astroRoot: join(root, 'site'),
    vault,
    assets: { publicDir: 'public/_media', publicBase: '/_media', vaultDir: '_attachments' },
    frontmatterAssets: [],
    collections: [{ name: 'notes', vaultDir: 'Notes', contentDir: 'src/content/notes' }],
    danglingRefPolicy: 'warn' as const,
  }
  assert.equal(transform(config).assetsCopied, 4)

  const fresh = join(root, 'fresh')
  const stats = exportVault({ ...config, vault: fresh })
  assert.deepEqual(stats.assetsMissing, [])
  assert.equal(stats.assetsCopied, 4)
  assert.equal(readFileSync(join(fresh, 'Notes', 'a.md'), 'utf8'), note)
  for (const f of ['pic.png', 'big.png', 'doc.pdf', 'media/clip.mp4']) {
    assert.ok(existsSync(join(fresh, '_attachments', f)), `${f} was not copied back`)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const cleanConfig = (root: string) => ({
  astroRoot: join(root, 'site'),
  vault: join(root, 'vault'),
  assets: { publicDir: 'public/_media', publicBase: '/_media', vaultDir: '_attachments' },
  frontmatterAssets: [],
  collections: [{ name: 'notes', vaultDir: 'Notes', contentDir: 'src/content/notes' }],
  danglingRefPolicy: 'warn' as const,
})

test('transform --clean keeps the output when the vault collection is empty or missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const config = cleanConfig(root)
  mkdirSync(join(config.vault, 'Notes'), { recursive: true })
  writeFileSync(join(config.vault, 'Notes', 'a.md'), 'hello\n')
  transform(config)
  const out = join(config.astroRoot, 'src/content/notes/a.md')
  assert.ok(existsSync(out))

  rmSync(join(config.vault, 'Notes', 'a.md'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  transform(config, { clean: true })
  assert.ok(existsSync(out), 'an empty source wiped the output')
  assert.equal(warn.mock.calls.length, 1)
  assert.match(
    String(warn.mock.calls[0]?.[0]),
    /^notes: --clean skipped, .* has no notes; .* kept$/,
  )

  rmSync(join(config.vault, 'Notes'), { recursive: true })
  transform(config, { clean: true })
  assert.ok(existsSync(out), 'a missing source wiped the output')
})

test('exportVault --clean keeps the vault when the Astro content dir is empty or missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const config = cleanConfig(root)
  mkdirSync(join(config.vault, 'Notes'), { recursive: true })
  const precious = join(config.vault, 'Notes', 'precious.md')
  writeFileSync(precious, 'keep me\n')

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  exportVault(config, { clean: true })
  assert.ok(existsSync(precious), 'a missing content dir wiped the vault')
  assert.equal(warn.mock.calls.length, 1)
  assert.match(String(warn.mock.calls[0]?.[0]), /^notes: --clean skipped/)

  mkdirSync(join(config.astroRoot, 'src/content/notes'), { recursive: true })
  exportVault(config, { clean: true })
  assert.ok(existsSync(precious), 'an empty content dir wiped the vault')
})

test('--clean still replaces the output when the source has notes', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const config = cleanConfig(root)
  mkdirSync(join(config.vault, 'Notes'), { recursive: true })
  writeFileSync(join(config.vault, 'Notes', 'a.md'), 'a\n')
  writeFileSync(join(config.vault, 'Notes', 'b.md'), 'b\n')
  transform(config)
  rmSync(join(config.vault, 'Notes', 'b.md'))
  transform(config, { clean: true, yes: true })
  assert.ok(existsSync(join(config.astroRoot, 'src/content/notes/a.md')))
  assert.ok(!existsSync(join(config.astroRoot, 'src/content/notes/b.md')), 'a stale note survived')
})

describe('--clean builds aside, reports removals, then swaps', () => {
  function withOrphan() {
    const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
    const config = cleanConfig(root)
    mkdirSync(join(config.vault, 'Notes'), { recursive: true })
    writeFileSync(join(config.vault, 'Notes', 'a.md'), 'new a\n')
    const dst = join(config.astroRoot, 'src/content/notes')
    mkdirSync(dst, { recursive: true })
    writeFileSync(join(dst, 'a.md'), 'old a\n')
    writeFileSync(join(dst, 'orphan.md'), 'only here\n')
    return { config, dst }
  }

  test('refuses without --yes, names the orphan and leaves the destination alone', () => {
    const { config, dst } = withOrphan()
    assert.throws(
      () => transform(config, { clean: true }),
      (e: Error) =>
        /--clean would remove 1 file[\s\S]*--yes/.test(e.message) &&
        e.message.includes(join(dst, 'orphan.md')),
    )
    assert.equal(readFileSync(join(dst, 'orphan.md'), 'utf8'), 'only here\n')
    assert.equal(readFileSync(join(dst, 'a.md'), 'utf8'), 'old a\n')
    assert.ok(!existsSync(`${dst}.markdown-vault-astro-tmp`), 'the temp build was left behind')
  })

  test('--yes removes the orphan and swaps the new build in', () => {
    const { config, dst } = withOrphan()
    const stats = transform(config, { clean: true, yes: true })
    assert.deepEqual(stats.removed, [join(dst, 'orphan.md')])
    assert.equal(stats.changed, 1)
    assert.equal(stats.added, 0)
    assert.ok(!existsSync(join(dst, 'orphan.md')))
    assert.equal(readFileSync(join(dst, 'a.md'), 'utf8'), 'new a\n')
    assert.ok(!existsSync(`${dst}.markdown-vault-astro-tmp`))
    assert.ok(!existsSync(`${dst}.markdown-vault-astro-old`))
  })

  test('--dry-run reports the removal and writes nothing, even with --yes', () => {
    const { config, dst } = withOrphan()
    const stats = transform(config, { clean: true, yes: true, dryRun: true })
    assert.deepEqual(stats.removed, [join(dst, 'orphan.md')])
    assert.equal(readFileSync(join(dst, 'a.md'), 'utf8'), 'old a\n')
    assert.ok(existsSync(join(dst, 'orphan.md')))
  })

  test('a run that throws partway leaves the destination unchanged', () => {
    const { config, dst } = withOrphan()
    writeFileSync(join(config.vault, 'Notes', 'b.md'), 'b\n')
    let n = 0
    const include = () => {
      if (++n === 2) throw new Error('boom')
      return true
    }
    assert.throws(() => transform(config, { clean: true, yes: true, include }), /boom/)
    assert.equal(readFileSync(join(dst, 'a.md'), 'utf8'), 'old a\n')
    assert.ok(existsSync(join(dst, 'orphan.md')))
    assert.ok(!existsSync(join(dst, 'b.md')))
    assert.ok(!existsSync(`${dst}.markdown-vault-astro-tmp`))
  })

  test('without --clean, orphans are warned about and kept', () => {
    const { config, dst } = withOrphan()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stats = transform(config)
    assert.deepEqual(stats.orphans, [join(dst, 'orphan.md')])
    assert.equal(warn.mock.calls.length, 1)
    assert.match(String(warn.mock.calls[0]?.[0]), /1 file\(s\).*no source/)
    assert.ok(existsSync(join(dst, 'orphan.md')))
    assert.equal(readFileSync(join(dst, 'a.md'), 'utf8'), 'new a\n')
  })

  test('an interrupted swap is recovered, not deleted, by the next run', () => {
    const { config, dst } = withOrphan()
    renameSync(dst, `${dst}.markdown-vault-astro-old`)
    assert.throws(() => transform(config, { clean: true }), /orphan\.md/)
    assert.ok(existsSync(join(dst, 'orphan.md')))
  })

  test('a plain run recovers an interrupted swap too', () => {
    const { config, dst } = withOrphan()
    renameSync(dst, `${dst}.markdown-vault-astro-old`)
    transform(config, {})
    assert.ok(existsSync(join(dst, 'orphan.md')))
    assert.ok(!existsSync(`${dst}.markdown-vault-astro-old`))
  })

  test('a leftover -old next to a live destination is refused, not deleted', () => {
    const { config, dst } = withOrphan()
    mkdirSync(`${dst}.markdown-vault-astro-old`)
    writeFileSync(join(`${dst}.markdown-vault-astro-old`, 'lost.md'), 'x\n')
    assert.throws(() => transform(config, { clean: true, yes: true }), /earlier run/)
    assert.ok(existsSync(join(`${dst}.markdown-vault-astro-old`, 'lost.md')))
  })

  test('a filter that rejects every note still swaps in an empty collection', () => {
    const { config, dst } = withOrphan()
    transform(config, { clean: true, yes: true, include: () => false })
    assert.deepEqual(readdirSync(dst), [])
  })

  test('a destination with no orphans cleans without --yes', () => {
    const { config, dst } = withOrphan()
    rmSync(join(dst, 'orphan.md'))
    const stats = transform(config, { clean: true })
    assert.deepEqual(stats.removed, [])
    assert.equal(readFileSync(join(dst, 'a.md'), 'utf8'), 'new a\n')
  })
})

test('exportVault does not copy through a `..` in a published URL', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const astroRoot = join(root, 'site')
  mkdirSync(join(astroRoot, 'src/content/notes'), { recursive: true })
  writeFileSync(join(root, 'secret.txt'), 's')
  writeFileSync(join(astroRoot, 'src/content/notes/a.md'), '![x](/_media/../../../secret.txt)\n')
  const vault = join(root, 'vault')
  const stats = exportVault(site(vault, astroRoot))
  assert.equal(stats.assetsCopied, 0)
  assert.ok(!existsSync(join(vault, '_attachments', '..', 'secret.txt')))
})

test('--clean refuses when the source and destination are nested', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const dir = join(root, 'x')
  mkdirSync(join(dir, 'Notes'), { recursive: true })
  writeFileSync(join(dir, 'Notes', 'a.md'), 'a\n')
  const config = {
    ...site(dir, dir),
    collections: [{ name: 'notes', vaultDir: 'Notes', contentDir: 'Notes' }],
  }
  assert.throws(() => transform(config, { clean: true }), /--clean refused/)
  assert.ok(existsSync(join(dir, 'Notes', 'a.md')))
})

test('hidden directories are not published as notes', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Notes/.trash'), { recursive: true })
  writeFileSync(join(vault, 'Notes/a.md'), 'a\n')
  writeFileSync(join(vault, 'Notes/.trash/old.md'), 'o\n')
  const astroRoot = join(root, 'site')
  transform(site(vault, astroRoot))
  assert.ok(existsSync(join(astroRoot, 'src/content/notes/a.md')))
  assert.ok(!existsSync(join(astroRoot, 'src/content/notes/.trash/old.md')))
})

test('an empty vault keeps the previous asset manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const astroRoot = join(root, 'site')
  mkdirSync(dirname(join(astroRoot, ASSET_MANIFEST)), { recursive: true })
  writeFileSync(join(astroRoot, ASSET_MANIFEST), '{"assets":{"a.pdf":"a.pdf"}}')
  transform(site(join(root, 'vault'), astroRoot))
  assert.match(readFileSync(join(astroRoot, ASSET_MANIFEST), 'utf8'), /a\.pdf/)
})

test('--clean checks every collection before it deletes anything', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  writeFileSync(join(vault, 'Notes', 'a.md'), 'a\n')
  const astroRoot = join(root, 'site')
  const config = {
    ...site(vault, astroRoot),
    collections: [
      { name: 'notes', vaultDir: 'Notes', contentDir: 'src/content/notes' },
      { name: 'same', vaultDir: 'Notes', contentDir: '../vault/Notes' },
    ],
  }
  mkdirSync(join(astroRoot, 'src/content/notes'), { recursive: true })
  writeFileSync(join(astroRoot, 'src/content/notes/keep.md'), 'k\n')
  assert.throws(() => transform(config, { clean: true }), /--clean refused/)
  assert.ok(
    existsSync(join(astroRoot, 'src/content/notes/keep.md')),
    'first collection was cleaned',
  )
})

describe('--clean refuses a destination broader than the collection', () => {
  const setup = (collection: { vaultDir: string; contentDir: string }, vaultRel = 'a/vault') => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'oa-run-')))
    const vault = join(root, vaultRel)
    mkdirSync(join(vault, 'Notes'), { recursive: true })
    mkdirSync(join(root, 'other'), { recursive: true })
    writeFileSync(join(vault, 'Notes', 'a.md'), 'a\n')
    writeFileSync(join(root, 'other', 'b.md'), 'b\n')
    mkdirSync(join(root, 'a/site/public/_media'), { recursive: true })
    writeFileSync(join(vault, 'precious.txt'), 'p')
    return {
      root,
      vault,
      config: {
        ...site(vault, join(root, 'a/site')),
        collections: [{ name: 'notes', ...collection }],
      },
    }
  }

  test('a vaultDir of `.` on export would delete the whole vault', () => {
    const { vault, config } = setup({ vaultDir: '.', contentDir: 'src/content/notes' })
    mkdirSync(join(config.astroRoot, 'src/content/notes'), { recursive: true })
    writeFileSync(join(config.astroRoot, 'src/content/notes/n.md'), 'n\n')
    assert.throws(() => exportVault(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(vault, 'precious.txt')))
    assert.ok(existsSync(join(vault, 'Notes', 'a.md')))
  })

  test('a contentDir of `.` on transform would delete the Astro project', () => {
    const { config } = setup({ vaultDir: '../../other', contentDir: '.' })
    writeFileSync(join(config.astroRoot, 'package.json'), '{}')
    assert.throws(() => transform(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(config.astroRoot, 'package.json')))
  })

  test('a destination that contains the vault', () => {
    const { vault, config } = setup({ vaultDir: '../../other', contentDir: '..' })
    assert.throws(() => transform(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(vault, 'precious.txt')))
  })

  test('a destination that contains the public asset directory', () => {
    const { config } = setup({ vaultDir: '../../other', contentDir: 'public' })
    assert.throws(() => transform(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(config.astroRoot, 'public/_media')))
  })

  test('a destination that is a git root', () => {
    const { config } = setup({ vaultDir: '../../other', contentDir: 'src/content/notes' })
    const dst = join(config.astroRoot, 'src/content/notes')
    mkdirSync(join(dst, '.git'), { recursive: true })
    assert.throws(() => transform(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(dst, '.git')))
  })

  test('a destination that is the home directory', () => {
    const { root, config } = setup({ vaultDir: '../../other', contentDir: '../../home' })
    mkdirSync(join(root, 'home'), { recursive: true })
    vi.stubEnv('HOME', join(root, 'home'))
    vi.stubEnv('USERPROFILE', join(root, 'home'))
    writeFileSync(join(root, 'home', 'mine.txt'), 'm')
    assert.throws(() => transform(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(root, 'home', 'mine.txt')))
  })

  test('a destination that is the working directory', () => {
    const { root, config } = setup({ vaultDir: '../../other', contentDir: '../../cwd' })
    mkdirSync(join(root, 'cwd'), { recursive: true })
    writeFileSync(join(root, 'cwd', 'mine.txt'), 'm')
    vi.spyOn(process, 'cwd').mockReturnValue(join(root, 'cwd'))
    assert.throws(() => transform(config, { clean: true }), /--clean refused/)
    assert.ok(existsSync(join(root, 'cwd', 'mine.txt')))
  })

  test('a plain collection folder inside the vault still cleans', () => {
    const { vault, config } = setup({ vaultDir: '../../other', contentDir: 'src/content/notes' })
    const exp = {
      ...config,
      collections: [{ name: 'notes', vaultDir: 'Notes', contentDir: 'src/content/notes' }],
    }
    transform(exp, { clean: true })
    writeFileSync(join(vault, 'Notes', 'stale.md'), 's\n')
    exportVault(exp, { clean: true, yes: true })
    assert.ok(!existsSync(join(vault, 'Notes', 'stale.md')))
    assert.ok(existsSync(join(vault, 'Notes', 'a.md')))
    assert.ok(existsSync(join(vault, 'precious.txt')))
  })
})

/** Write `files` under a fresh temp dir and return its path. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'oa-run-'))
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  return root
}

describe('exportVault puts each asset where its embed finds it', () => {
  const note =
    '![[chart.png]]\n\n![[_attachments/chart.png]]\n\n![[images/d.png]]\n\n![[clip.mp4]]\n'
  const setup = () => {
    const root = tree({
      'vault/Notes/a.md': note,
      'vault/chart.png': 'root',
      'vault/_attachments/chart.png': 'attached',
      'vault/images/d.png': 'd',
      'vault/media/clip.mp4': 'clip',
    })
    const config = cleanConfig(root)
    transform(config)
    return { root, config }
  }

  test('into the same vault: no file is overwritten with another, none is duplicated', () => {
    const { config } = setup()
    const before = readdirSync(config.vault, { recursive: true }).sort()
    const stats = exportVault(config)
    assert.equal(stats.assetsCopied, 4)
    assert.equal(readFileSync(join(config.vault, 'chart.png'), 'utf8'), 'root')
    assert.equal(readFileSync(join(config.vault, '_attachments/chart.png'), 'utf8'), 'attached')
    assert.deepEqual(readdirSync(config.vault, { recursive: true }).sort(), before)
    assert.equal(readFileSync(join(config.vault, 'Notes/a.md'), 'utf8'), note)
  })

  test('into a fresh vault: two files of one name keep apart', () => {
    const { root, config } = setup()
    const fresh = join(root, 'fresh')
    exportVault({ ...config, vault: fresh })
    const again = { ...config, vault: fresh, astroRoot: join(root, 'site2') }
    assert.deepEqual(transform(again).assetsMissing, [])
    const media = join(again.astroRoot, 'public/_media')
    assert.equal(readFileSync(join(media, 'chart.png'), 'utf8'), 'root')
    assert.equal(readFileSync(join(media, '_attachments/chart.png'), 'utf8'), 'attached')
    assert.equal(readFileSync(join(media, 'images/d.png'), 'utf8'), 'd')
    assert.equal(
      readFileSync(join(again.astroRoot, 'src/content/notes/a.md'), 'utf8'),
      readFileSync(join(config.astroRoot, 'src/content/notes/a.md'), 'utf8'),
    )
  })

  test('one of two namesakes exported alone goes to the asset dir', () => {
    const root = tree({
      'site/src/content/notes/a.md': '![x](/_media/_attachments/chart.png)\n',
      'site/public/_media/chart.png': 'root',
      'site/public/_media/_attachments/chart.png': 'attached',
    })
    const config = cleanConfig(root)
    exportVault(config)
    assert.equal(readFileSync(join(config.vault, '_attachments/chart.png'), 'utf8'), 'attached')
    assert.ok(!existsSync(join(config.vault, '_attachments/_attachments')))
  })

  test('a vault file that differs from the published one is kept, with a warning', () => {
    const root = tree({
      'site/src/content/notes/a.md':
        '![l](/_media/logo.png) ![x](/_media/x.png) ![y](/_media/_attachments/x.png)\n',
      'site/public/_media/logo.png': 'site logo',
      'site/public/_media/x.png': 'site x',
      'site/public/_media/_attachments/x.png': 'site attached x',
      'vault/logo.png': 'mine',
      'vault/x.png': 'my x',
    })
    const config = cleanConfig(root)
    const read = (rel: string) => readFileSync(join(config.vault, rel), 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    exportVault(config, { dryRun: true })
    assert.equal(warn.mock.calls.length, 2, 'a dry run warns too')
    const stats = exportVault(config)
    assert.equal(stats.assetsCopied, 2)
    assert.equal(read('logo.png'), 'mine')
    assert.equal(read('_attachments/logo.png'), 'site logo')
    assert.equal(read('x.png'), 'my x')
    assert.equal(read('_attachments/x.png'), 'site attached x')
    assert.equal(exportVault(config).assetsCopied, 2, 'a second export finds its own copies')
    const said = warn.mock.calls.slice(2).map((c) => String(c[0]))
    assert.match(said[0]!, /logo\.png is not the file published as logo\.png and was kept.*put at/)
    assert.match(said[1]!, /x\.png is not the file published as x\.png and was kept.*not copied/)
  })

  test('an edited vault file is kept, and so is its namesake in the asset dir', () => {
    const root = tree({
      'vault/Notes/a.md': '![[x.png]]\n',
      'vault/x.png': 'root v1',
      'vault/_attachments/x.png': 'attached',
    })
    const config = cleanConfig(root)
    transform(config)
    // The same length, so only the bytes tell them apart.
    writeFileSync(join(config.vault, 'x.png'), 'root v2')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    assert.equal(exportVault(config).assetsCopied, 0)
    assert.equal(readFileSync(join(config.vault, 'x.png'), 'utf8'), 'root v2')
    assert.equal(readFileSync(join(config.vault, '_attachments/x.png'), 'utf8'), 'attached')
    assert.match(String(warn.mock.calls[0]?.[0]), /was not copied/)
  })

  test('two published namesakes keep apart in a vault that has only one', () => {
    const root = tree({
      'site/src/content/notes/a.md': '![x](/_media/x.png) ![y](/_media/_attachments/x.png)\n',
      'site/public/_media/x.png': 's1',
      'site/public/_media/_attachments/x.png': 's2',
      'vault/_attachments/x.png': 'old s2',
    })
    const config = cleanConfig(root)
    exportVault(config)
    assert.equal(readFileSync(join(config.vault, 'x.png'), 'utf8'), 's1')
    assert.equal(readFileSync(join(config.vault, '_attachments/x.png'), 'utf8'), 's2')
  })

  test('an asset the site changed is updated in the asset dir, `.` included', () => {
    for (const vaultDir of ['_attachments', '.']) {
      const root = tree({
        'site/src/content/notes/a.md': '![x](/_media/x.png)\n',
        'site/public/_media/x.png': 'new',
      })
      const base = cleanConfig(root)
      const config = { ...base, assets: { ...base.assets, vaultDir } }
      const file = join(config.vault, vaultDir, 'x.png')
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'old')
      exportVault(config)
      assert.equal(readFileSync(file, 'utf8'), 'new')
    }
  })

  test('an asset inside a cleaned collection moves to the asset dir, as reported', () => {
    const root = tree({
      'vault/Notes/a.md': '![[Notes/img/x.png]]\n',
      'vault/Notes/img/x.png': 'x',
    })
    const config = cleanConfig(root)
    transform(config)
    const stats = exportVault(config, { clean: true, yes: true })
    assert.deepEqual(stats.removed, [join(config.vault, 'Notes/img/x.png')])
    assert.ok(!existsSync(join(config.vault, 'Notes/img/x.png')))
    assert.equal(readFileSync(join(config.vault, '_attachments/Notes/img/x.png'), 'utf8'), 'x')
  })

  test('--clean keeps an asset-dir file that has the path a removed one would move to', () => {
    const moved = '_attachments/Notes/img/x.png'
    const root = tree({
      'vault/Notes/a.md': '![[Notes/img/x.png]]\n',
      'vault/Notes/img/x.png': 'pasted',
      [`vault/${moved}`]: 'precious',
    })
    const config = cleanConfig(root)
    transform(config)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    exportVault(config, { clean: true, yes: true, dryRun: true })
    exportVault(config, { clean: true, yes: true })
    assert.equal(readFileSync(join(config.vault, moved), 'utf8'), 'precious')
    const said = warn.mock.calls.map((c) => String(c[0]))
    assert.equal(said.length, 2)
    for (const line of said) assert.match(line, /_attachments.Notes.img.x\.png is not the file/)
  })

  test('a --clean dry run does not say it keeps a file it lists as removed', () => {
    const root = tree({ 'vault/Notes/a.md': '![[img.png]]\n', 'vault/Notes/img.png': 'v1' })
    const config = cleanConfig(root)
    transform(config)
    writeFileSync(join(config.vault, 'Notes/img.png'), 'v2')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stats = exportVault(config, { clean: true, dryRun: true })
    assert.deepEqual(stats.removed, [join(config.vault, 'Notes/img.png')])
    assert.equal(warn.mock.calls.length, 0)
  })

  test('--clean does not say it keeps a file reached through a link it removed', () => {
    const root = tree({ 'vault/Notes/a.md': '![[x.png]]\n', 'vault/_attachments/x.png': 'x' })
    const config = cleanConfig(root)
    symlinkSync('../_attachments', join(config.vault, 'Notes/img'), 'dir')
    transform(config)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    exportVault(config, { clean: true, yes: true })
    assert.equal(warn.mock.calls.length, 0)
  })

  test('a published name with no file behind it does not move its namesake', () => {
    const root = tree({
      'site/src/content/notes/a.md': '![x](/_media/x.png) ![[_attachments/x.png|300]]\n',
      'site/public/_media/x.png': 'x',
      'vault/_attachments/x.png': 'x',
    })
    const config = cleanConfig(root)
    exportVault(config)
    assert.ok(!existsSync(join(config.vault, 'x.png')))
  })

  test('an image URL that can name no file is a missing asset, not a crash', () => {
    const root = tree({
      'site/src/content/notes/a.md': `![d](/_media/images) ![n](/_media/a%00b.png) ![l](/_media/${'l'.repeat(300)}) ![p](/_media/p.png)\n`,
      'site/public/_media/images/z.png': 'z',
      'site/public/_media/p.png': 'p',
    })
    const config = cleanConfig(root)
    const stats = exportVault(config)
    assert.deepEqual(stats.assetsMissing, ['images', 'a\0b.png', 'l'.repeat(300)])
    assert.equal(readFileSync(join(config.vault, '_attachments/p.png'), 'utf8'), 'p')
  })

  test('an asset dir outside the vault still receives the files', () => {
    const root = tree({
      'site/src/content/notes/a.md': '![x](/_media/p.png)\n',
      'site/public/_media/p.png': 'p',
    })
    const config = cleanConfig(root)
    exportVault({ ...config, assets: { ...config.assets, vaultDir: '../shared' } })
    assert.equal(readFileSync(join(root, 'shared/p.png'), 'utf8'), 'p')
  })
})

test('a name no embed can hold survives the round trip, frontmatter and body', () => {
  const page = '---\ncover: "/_media/a%23b.png"\n---\n![y](/_media/c%23d.png)\n'
  const root = tree({
    'site/src/content/notes/a.md': page,
    'site/public/_media/a#b.png': 'ab',
    'site/public/_media/c#d.png': 'cd',
  })
  const config = { ...cleanConfig(root), frontmatterAssets: ['cover'] }
  exportVault(config)
  const again = { ...config, astroRoot: join(root, 'site2') }
  const stats = transform(again)
  assert.deepEqual(stats.assetsMissing, [])
  assert.equal(readFileSync(join(again.astroRoot, 'src/content/notes/a.md'), 'utf8'), page)
  assert.equal(readFileSync(join(again.astroRoot, 'public/_media/a#b.png'), 'utf8'), 'ab')
  assert.equal(readFileSync(join(again.astroRoot, 'public/_media/c#d.png'), 'utf8'), 'cd')
})

describe('--clean on a destination that is a symlink', () => {
  const setup = () => {
    const root = tree({ 'vault/Notes/a.md': 'new\n', 'real/a.md': 'old\n', 'real/b.md': 'b\n' })
    const config = cleanConfig(root)
    const dst = join(config.astroRoot, 'src/content/notes')
    mkdirSync(dirname(dst), { recursive: true })
    symlinkSync('../../../real', dst, 'dir')
    return { root, config, dst }
  }

  test('the directory it names is replaced and the link stays', () => {
    const { root, config, dst } = setup()
    const stats = transform(config, { clean: true, yes: true })
    assert.deepEqual(stats.removed, [join(dst, 'b.md')])
    assert.ok(lstatSync(dst).isSymbolicLink())
    assert.deepEqual(readdirSync(join(root, 'real')), ['a.md'])
    assert.equal(readFileSync(join(root, 'real/a.md'), 'utf8'), 'new\n')
    assert.deepEqual(readdirSync(root).sort(), ['real', 'site', 'vault'])
  })

  test('an interrupted swap behind the link is recovered', () => {
    const { root, config, dst } = setup()
    renameSync(join(root, 'real'), join(root, 'real.markdown-vault-astro-old'))
    transform(config)
    assert.equal(readFileSync(join(dst, 'b.md'), 'utf8'), 'b\n')
    assert.deepEqual(readdirSync(root).sort(), ['real', 'site', 'vault'])
  })

  test.each([
    ['the source of another collection', 'vault/B', undefined],
    ['the destination of another collection', 'shared', 'shared'],
    ['a folder in the destination of another collection', 'shared', 'shared/sub'],
  ])('a link to %s is refused, and nothing changes', (_what, a, b) => {
    const root = tree({
      'vault/A/a.md': 'a\n',
      'vault/B/b.md': 'b\n',
      'shared/sub/old.md': 'old\n',
      'site/src/content/keep.txt': '',
    })
    const content = join(root, 'site/src/content')
    symlinkSync(join(root, a), join(content, 'a'), 'dir')
    if (b) symlinkSync(join(root, b), join(content, 'b'), 'dir')
    const config = {
      ...cleanConfig(root),
      collections: [
        { name: 'a', vaultDir: 'A', contentDir: 'src/content/a' },
        { name: 'b', vaultDir: 'B', contentDir: 'src/content/b' },
      ],
    }
    const before = readdirSync(root, { recursive: true }).sort()
    assert.throws(() => transform(config, { clean: true, yes: true }), /--clean refused/)
    assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before)
    assert.equal(readFileSync(join(root, 'vault/B/b.md'), 'utf8'), 'b\n')
  })

  test('a dangling link into another collection is refused', () => {
    const { config, dst } = setup()
    rmSync(dst)
    mkdirSync(join(config.vault, 'B'))
    symlinkSync(join(config.vault, 'B/new'), dst, 'dir')
    const collections = [
      ...config.collections,
      { name: 'b', vaultDir: 'B', contentDir: 'src/content/b' },
    ]
    assert.throws(() => transform({ ...config, collections }, { clean: true }), /--clean refused/)
  })

  test('a source file that is a link into the destination is refused', () => {
    const { root, config } = setup()
    symlinkSync(join(root, 'real/b.md'), join(config.vault, 'Notes/b.md'))
    assert.throws(() => transform(config, { clean: true, yes: true }), /--clean refused/)
    assert.equal(readFileSync(join(root, 'real/b.md'), 'utf8'), 'b\n')
  })
})

describe('symlinks in the vault', () => {
  /** A vault with links that stay in it, links that leave it, and links to its dot entries. */
  function linked() {
    const root = mkdtempSync(join(tmpdir(), 'oa-links-'))
    const vault = join(root, 'vault')
    const outside = join(root, 'outside')
    for (const dir of ['Notes', 'Other/sub', '_attachments', 'media', '.git', '.trash']) {
      mkdirSync(join(vault, dir), { recursive: true })
    }
    mkdirSync(join(outside, 'folder'), { recursive: true })
    writeFileSync(join(vault, 'Notes/a.md'), '![[in.png]] ![[out.png]]\n')
    writeFileSync(join(vault, 'Other/real.md'), 'real\n')
    writeFileSync(join(vault, 'Other/sub/deep.md'), 'deep\n')
    writeFileSync(join(vault, 'media/pic.png'), 'pic')
    writeFileSync(join(vault, '.git/config'), 'token\n')
    writeFileSync(join(vault, '.trash/old.md'), 'old\n')
    writeFileSync(join(outside, 'private.md'), 'private\n')
    writeFileSync(join(outside, 'private.png'), 'private')
    writeFileSync(join(outside, 'folder/private.md'), 'private\n')
    symlinkSync('../Other/real.md', join(vault, 'Notes/in.md'))
    symlinkSync('../Other/sub', join(vault, 'Notes/in-dir'), 'dir')
    symlinkSync('../media/pic.png', join(vault, '_attachments/in.png'))
    symlinkSync(join(outside, 'private.md'), join(vault, 'Other/hop.md'))
    symlinkSync(join(outside, 'private.md'), join(vault, 'Notes/out.md'))
    symlinkSync('../Other/hop.md', join(vault, 'Notes/out-chain.md'))
    symlinkSync(join(outside, 'folder'), join(vault, 'Notes/out-dir'), 'dir')
    symlinkSync(join(outside, 'private.png'), join(vault, '_attachments/out.png'))
    symlinkSync('../.git/config', join(vault, 'Notes/hidden.md'))
    symlinkSync('../.trash', join(vault, 'Notes/hidden-dir'), 'dir')
    return { root, vault, outside, astroRoot: join(root, 'site') }
  }

  const notesIn = (astroRoot: string): string[] =>
    readdirSync(join(astroRoot, 'src/content/notes'), { recursive: true, encoding: 'utf8' })
      .filter((rel) => rel.endsWith('.md'))
      .map((rel) => rel.replaceAll('\\', '/'))
      .sort()

  test('by default only those that stay in it, and lead to no dot entry, are published', () => {
    const { vault, astroRoot } = linked()
    const stats = transform(site(vault, astroRoot))
    assert.deepEqual(notesIn(astroRoot), ['a.md', 'in-dir/deep.md', 'in.md'])
    assert.deepEqual(readdirSync(join(astroRoot, 'public/_media')), ['in.png'])
    assert.deepEqual(stats.assetsMissing, ['out.png'])
  })

  test('a vault that is itself a symlink publishes the same', () => {
    const { root, vault, astroRoot } = linked()
    symlinkSync(vault, join(root, 'alias'), 'dir')
    transform(site(join(root, 'alias'), astroRoot))
    assert.deepEqual(notesIn(astroRoot), ['a.md', 'in-dir/deep.md', 'in.md'])
  })

  test('symlinks: follow publishes what every link leads to', () => {
    const { vault, astroRoot } = linked()
    const stats = transform({ ...site(vault, astroRoot), symlinks: 'follow' })
    assert.deepEqual(notesIn(astroRoot), [
      'a.md',
      'hidden-dir/old.md',
      'hidden.md',
      'in-dir/deep.md',
      'in.md',
      'out-chain.md',
      'out-dir/private.md',
    ])
    assert.deepEqual(stats.assetsMissing, [])
  })

  test('a named folder may lead out of the vault, and links may lead into it but not past it', () => {
    const { vault, outside, astroRoot } = linked()
    for (const dir of ['Notes', '_attachments']) {
      rmSync(join(vault, dir), { recursive: true })
      mkdirSync(join(outside, dir, 'sub'), { recursive: true })
      symlinkSync(join(outside, dir), join(vault, dir), 'dir')
    }
    writeFileSync(join(outside, 'Notes/a.md'), '![[p.png]] ![[out.png]] ![[Other/hero.png]]\n')
    writeFileSync(join(outside, 'Notes/sub/real.md'), 'real\n')
    writeFileSync(join(outside, '_attachments/p.png'), 'p')
    writeFileSync(join(outside, '_attachments/sub/hero.png'), 'hero')
    symlinkSync('sub/real.md', join(outside, 'Notes/alias.md'))
    symlinkSync('../private.md', join(outside, 'Notes/out.md'))
    symlinkSync('../private.png', join(outside, '_attachments/out.png'))
    symlinkSync('../_attachments/sub/hero.png', join(vault, 'Other/hero.png'))
    const stats = transform(site(vault, astroRoot))
    assert.deepEqual(notesIn(astroRoot), ['a.md', 'alias.md'])
    assert.deepEqual(stats.assetsMissing, ['out.png'])
    assert.equal(stats.assetsCopied, 2)
  })

  test('a folder above a named one may lead out of the vault', () => {
    const { vault, outside, astroRoot } = linked()
    mkdirSync(join(outside, 'A/B'), { recursive: true })
    writeFileSync(join(outside, 'A/B/n.md'), '![[p.png]]\n')
    writeFileSync(join(outside, 'A/B/p.png'), 'p')
    symlinkSync(join(outside, 'A'), join(vault, 'A'), 'dir')
    const config = site(vault, astroRoot)
    config.collections[0]!.vaultDir = 'A/B'
    const stats = transform(config)
    assert.deepEqual(stats.assetsMissing, [])
    assert.equal(stats.assetsCopied, 1)
  })

  test('the asset folder does not open a dot folder of the vault', () => {
    const { vault, astroRoot } = linked()
    rmSync(join(vault, '_attachments'), { recursive: true })
    symlinkSync('.git', join(vault, '_attachments'), 'dir')
    writeFileSync(join(vault, 'Notes/a.md'), '![[packed.png]]\n')
    writeFileSync(join(vault, '.git/packed.png'), 'x')
    assert.deepEqual(transform(site(vault, astroRoot)).assetsMissing, ['packed.png'])
  })

  test('a linked folder of assets counts by the same rule', () => {
    const { vault, outside, astroRoot } = linked()
    mkdirSync(join(vault, 'media/set'))
    writeFileSync(join(vault, 'media/set/one.png'), '1')
    writeFileSync(join(outside, 'folder/two.png'), '2')
    symlinkSync('../media/set', join(vault, '_attachments/in-set'), 'dir')
    symlinkSync(join(outside, 'folder'), join(vault, '_attachments/out-set'), 'dir')
    writeFileSync(join(vault, 'Notes/a.md'), '![[one.png]] ![[two.png]]\n')
    assert.deepEqual(transform(site(vault, astroRoot)).assetsMissing, ['two.png'])
  })

  test('a missing vault does not open links in a collection folder elsewhere', () => {
    const { root, outside, astroRoot } = linked()
    writeFileSync(join(outside, 'folder/a.md'), 'a\n')
    symlinkSync('../private.md', join(outside, 'folder/out.md'))
    const config = site(join(root, 'gone'), astroRoot)
    config.collections[0]!.vaultDir = join(outside, 'folder')
    transform(config)
    assert.deepEqual(notesIn(astroRoot), ['a.md', 'private.md'])
  })
})
