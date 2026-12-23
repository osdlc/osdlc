/**
 * The posting subcommands through `main`, against a fake `gh` runner: which repository each call
 * names, what it prints, and its exit codes.
 */
import { afterAll, describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'

import { main } from '../src/cli.ts'

const root = mkdtempSync(join(tmpdir(), 'review-state-post-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const body = join(root, 'body.md')
writeFileSync(body, 'Thanks')

/** Run `argv` with a gh that prints `stdout` for every call; returns its argvs, the exit code and the JSON. */
function run(argv: string[], stdout = '') {
  const calls: string[][] = []
  const gh: CommandRunner = {
    run(args) {
      calls.push([...args])
      return { exitCode: 0, stdout, stderr: '' }
    },
  }
  let out = ''
  const code = main(argv, { stdout: (t) => (out += t), stderr: () => {}, cwd: root, gh })
  return { calls, code, json: JSON.parse(out) as unknown }
}

describe('posting subcommands', () => {
  test('--repo names the repository a comment goes to', () => {
    const r = run(['comment', '7', '--body-file', body, '--repo', 'o/r'], 'https://x.test/7\n')
    expect(r.code).toBe(0)
    expect(r.json).toEqual({ url: 'https://x.test/7', stampedAt: null })
    expect(r.calls[0]!.join(' ')).toContain('--repo o/r')
  })

  test('reply and resolve-thread print what GitHub returned', () => {
    const comment = {
      url: 'https://x.test/r',
      createdAt: 'c',
      pullRequestReview: { submittedAt: 's' },
    }
    const replied = run(
      ['reply', '7', '--thread', 'PRRT_x', '--body-file', body],
      JSON.stringify({ data: { addPullRequestReviewThreadReply: { comment } } }),
    )
    expect(replied.json).toEqual({ url: 'https://x.test/r', stampedAt: 's' })
    expect(replied.calls[0]).toContain('body=Thanks')
    const resolved = run(
      ['resolve-thread', '7', '--thread', 'PRRT_x'],
      JSON.stringify({ data: { resolveReviewThread: { thread: { isResolved: true } } } }),
    )
    expect(resolved.json).toEqual({ resolved: true })
    expect(resolved.calls[0]).toContain('threadId=PRRT_x')
  })

  test('an empty --repo is a usage error and posts nothing', () => {
    for (const argv of [
      ['comment', '7', '--body-file', body, '--repo', ''],
      ['reply', '7', '--thread', 'PRRT_x', '--body-file', body, '--repo='],
    ]) {
      const r = run(argv)
      expect(r.code).toBe(2)
      expect(r.json).toEqual({ error: 'missing --repo' })
      expect(r.calls).toEqual([])
    }
  })

  test('a refused post exits 1 with its kind', () => {
    const payload = join(root, 'review.json')
    writeFileSync(payload, JSON.stringify({ commit_id: 'aaa', body: 'Review' }))
    const post = ['post', '7', '--payload', payload, '--repo', 'o/r']
    const pullRequest = { number: 7, headRefOid: 'bbb' }
    const r = run(post, JSON.stringify({ data: { repository: { pullRequest } } }))
    expect(r.code).toBe(1)
    expect(r.json).toMatchObject({ kind: 'head-moved' })
    expect(r.calls).toHaveLength(1)
  })

  test('a gh answer that cannot be read is named as such, not printed as the error', () => {
    const payload = join(root, 'review.json')
    writeFileSync(payload, JSON.stringify({ commit_id: 'aaa', body: 'Review' }))
    const r = run(['post', '7', '--payload', payload, '--repo', 'o/r'], '{"number":')
    expect(r.code).toBe(1)
    expect(r.json).toEqual({
      error: 'gh answered, but its output could not be read completely. {"number":',
    })
  })
})
