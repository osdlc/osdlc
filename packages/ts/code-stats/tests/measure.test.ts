import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { CodeStatsError } from '../src/error.ts'
import {
  compareChanges,
  countTree,
  diffChange,
  measureChange,
  writePrBody,
  writePrComment,
} from '../src/measure.ts'
import { STATS_COMMENT_MARKER, statsComment } from '../src/report/comment.ts'
import { STATS_SECTION } from '../src/report/splice.ts'
import { compareReportSchema, countReportSchema, diffReportSchema } from '../src/report/schema.ts'
import { fakeRunner } from '@osdlc/command-seam/testing'
import { prGh, testRepo } from './repo-fixture.ts'

const MOVED = 'export const configuration = loadConfiguration()'

function sampleRepo() {
  const r = testRepo()
  const base = r.commit('base', {
    'src/a.ts': `import { x } from './x.ts'\n\n/** A. */\n${MOVED}\nexport const a = x + 1\n`,
    'src/b.ts': 'export const b = 2\n',
    'README.md': '# Sample\n',
    'bun.lock': '{}\n',
    '.gitattributes': 'src/gen.ts linguist-generated\n',
    'src/gen.ts': 'export const generated = true\n',
  })
  r.git('switch', '-q', '-c', 'feature')
  const head = r.commit('feature', {
    'src/a.ts': `import { x } from './x.ts'\n\n/** A. */\nexport const a = x + 2\n`,
    'src/b.ts': `export const b = 2\n${MOVED}\n`,
    'src/gen.ts': 'export const generated = false\n',
  })
  return { r, base, head }
}

describe('countTree', () => {
  test('a revision and a subtree', () => {
    const { r, head } = sampleRepo()
    r.write({ 'src/new.ts': '// draft\n' })

    const all = countTree({ cwd: r.dir })
    expect(countReportSchema.parse(all)).toEqual(all)
    expect(all.source).toEqual({ label: 'HEAD', commit: head })
    expect(all.groups.generated.files).toBe(2)
    expect(all.languages.map((l) => l.language)).toContain('TypeScript')

    const src = countTree({ cwd: r.dir, paths: ['src'] })
    expect(src.files).toBe(3)

    const noLinguist = countTree({ cwd: r.dir, paths: ['src'], linguist: false })
    expect(noLinguist.groups.generated.files).toBe(0)
  })
})

test('countTree from a cwd reached through a symlink', () => {
  const { r } = sampleRepo()
  const link = join(mkdtempSync(join(tmpdir(), 'code-stats-link-')), 'repo')
  symlinkSync(r.dir, link)
  expect(countTree({ cwd: link, paths: ['src'] }).files).toBe(3)
  // An absolute path keeps the symlink, as a shell's $PWD does.
  expect(countTree({ cwd: link, paths: [join(link, 'src')] }).files).toBe(3)
})

test('countTree takes an absolute path that reaches the repository through a symlink', () => {
  const { r } = sampleRepo()
  symlinkSync('a.ts', join(r.dir, 'src', 'alias.ts'))
  symlinkSync('src', join(r.dir, 'folder-link'), 'dir')
  symlinkSync('.', join(r.dir, 'self'), 'dir')
  r.commit('tracked links')
  const outside = mkdtempSync(join(tmpdir(), 'code-stats-link-'))
  const link = join(outside, 'repo')
  symlinkSync(r.dir, link, 'junction')
  symlinkSync(join(r.dir, 'src'), join(outside, 'src'), 'junction')
  const count = (...paths: string[]) => countTree({ cwd: r.dir, paths })
  expect(count(join(link, 'src')).files).toBe(count('src').files)
  expect(count(join(link, 'src', 'a.ts')).files).toBe(1)
  expect(count(link).files).toBe(count(r.dir).files)
  expect(count(join(outside, 'src')).files).toBe(count('src').files)
  // A tracked link is itself, as it is by its relative path, and not the file it leads to.
  for (const tracked of ['src/alias.ts', 'folder-link', 'folder-link/', 'self'])
    expect(count(`${link}/${tracked}`).files, tracked).toBe(count(tracked).files)
  // A folder that is not on disk is still inside the repository.
  expect(count(join(link, 'gone', 'deep')).files).toBe(0)
  expect(() => count(join(tmpdir(), 'elsewhere'))).toThrow('is outside the repository')
})

describe('diffChange and compareChanges', () => {
  test('a branch: moved, changed and generated lines', () => {
    const { r } = sampleRepo()
    const report = diffChange({ kind: 'merge-base', base: 'main', head: 'feature' }, { cwd: r.dir })
    expect(diffReportSchema.parse(report)).toEqual(report)
    expect(report.kindOperations.logic).toEqual({ added: 0, removed: 0, changed: 1, moved: 1 })
    expect(report.groups.generated).toEqual({ files: 1, added: 1, removed: 1 })
    expect(report.notes).toEqual([])
  })

  test('measureChange keeps the parsed diff and the texts it read; analysis can be left out', () => {
    const { r } = sampleRepo()
    const spec = { kind: 'merge-base', base: 'main', head: 'feature' } as const
    const m = measureChange(spec, { cwd: r.dir, analysis: false })
    expect(m.files.map((f) => f.path).sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/gen.ts'])
    expect(m.texts.head.get('src/b.ts')).toEqual({
      kind: 'text',
      text: `export const b = 2\n${MOVED}\n`,
    })
    expect(m.texts.base.get('src/b.ts')).toEqual({ kind: 'text', text: 'export const b = 2\n' })
    expect(m.report.api.status).toBe('skipped')
    expect(m.report.notes).toEqual([])
    expect(m.report.kindOperations).toEqual(diffChange(spec, { cwd: r.dir }).kindOperations)
  })

  test('the same change measured twice compares equal', () => {
    const { r, base, head } = sampleRepo()
    const spec = { kind: 'range', base, head } as const
    const report = compareChanges(spec, spec, { cwd: r.dir })
    expect(compareReportSchema.parse(report)).toEqual(report)
    expect(report.a.kindOperations).toEqual(report.b.kindOperations)
  })
})

describe('writePrBody', () => {
  test('splices the block into the body once', () => {
    const { r } = sampleRepo()
    const block = `${STATS_SECTION.start}\ntable\n${STATS_SECTION.end}`
    const gh = prGh({ number: 4, body: 'Summary\n' })
    const { edits } = gh
    const options = { cwd: r.dir, runners: { gh: gh.runner } }
    expect(writePrBody(4, block, options)).toBe(true)
    expect(edits).toEqual([`Summary\n\n## Change statistics\n\n${block}\n`])
    expect(writePrBody(4, block, options)).toBe(false)
    expect(edits).toHaveLength(1)
  })
  test('a gh failure keeps its classified reason and hint', () => {
    const { r } = sampleRepo()
    const signedOut = fakeRunner(() => ({
      exitCode: 4,
      stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
    }))
    const write = () => writePrBody(4, 'x', { cwd: r.dir, runners: { gh: signedOut.runner } })
    expect(write).toThrow('could not read PR #4: gh is not signed in to GitHub')
    try {
      write()
    } catch (e) {
      expect((e as CodeStatsError).failure?.kind).toBe('not-authenticated')
    }
  })
})

describe('writePrComment', () => {
  const block = `${STATS_SECTION.start}\ntable\n${STATS_SECTION.end}`

  test('posts one comment, then edits it, and leaves it when nothing changed', () => {
    const { r } = sampleRepo()
    const other = { id: 7, body: 'Looks good', html_url: 'https://x/7' }
    const gh = prGh({ number: 4 }, [other])
    const options = { cwd: r.dir, runners: { gh: gh.runner } }

    const first = writePrComment(4, block, options)
    expect(first.action).toBe('posted')
    expect(first.url).toMatch(/#issuecomment-101$/)
    expect(gh.comments[1]?.body).toBe(statsComment(block))
    expect(gh.comments[1]?.body.startsWith(`${STATS_COMMENT_MARKER}\n## Change statistics\n`)).toBe(
      true,
    )

    expect(writePrComment(4, block, options)).toEqual({ action: 'unchanged', url: first.url })
    const changed = writePrComment(4, block.replace('table', 'new table'), options)
    expect(changed).toEqual({ action: 'edited', url: first.url })
    expect(gh.comments[1]?.body).toContain('new table')
    expect(gh.writes).toEqual(['post', 'patch 101'])
    expect(gh.comments[0]).toEqual(other)
  })

  test('a failed comment read or write is an error', () => {
    const { r } = sampleRepo()
    const down = fakeRunner(() => ({ exitCode: 1, stderr: 'HTTP 403: Resource not accessible' }))
    expect(() => writePrComment(4, block, { cwd: r.dir, runners: { gh: down.runner } })).toThrow(
      'could not read the comments of PR #4',
    )
  })
})

describe('statsComment', () => {
  test('cuts a long table at a line end and says how to print it whole', () => {
    const rows = Array.from({ length: 50 }, (_, i) => `| row ${i} | 1 |`).join('\n')
    const body = statsComment(`${STATS_SECTION.start}\n${rows}\n${STATS_SECTION.end}`, 400)
    expect(body.length).toBeLessThanOrEqual(400)
    expect(body.startsWith(STATS_COMMENT_MARKER)).toBe(true)
    expect(body).toMatch(/\| 1 \|\n\n_The table is cut to fit a comment\./)
    expect(body).not.toContain(STATS_SECTION.end)
  })
})
