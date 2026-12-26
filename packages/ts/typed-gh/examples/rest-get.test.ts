/**
 * A REST GET through `gh api`. It never throws. The result says whether it
 * worked. Pass an `etag` to make the request conditional.
 */

import { expect, test } from 'vitest'

import { Gh, type ApiOptions, type ApiResponse, type CommandRunner } from '@osdlc/typed-gh'

/** A runner that records each call's argv and answers every call with `stdout`. */
function answering(stdout: string, exitCode = 0) {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push(argv)
      return { exitCode, stdout, stderr: exitCode === 0 ? '' : 'gh: Not Found (HTTP 404)' }
    },
  }
  return { runner, calls }
}

test("read an endpoint; {owner} and {repo} are the client's repository", () => {
  const { runner, calls } = answering('[{"id":1}]')
  const gh = new Gh({ runner, repo: 'acme/widgets' })

  const res: ApiResponse = gh.api('repos/{owner}/{repo}/issues/7/comments')

  expect(calls).toEqual([['api', 'repos/acme/widgets/issues/7/comments']])
  expect(res).toMatchObject({ ok: true, status: 200, body: [{ id: 1 }] })
})

test('a failure is a value: ok is false and nothing throws', () => {
  const { runner, calls } = answering('', 1)

  const res = new Gh({ runner, repo: 'acme/widgets' }).api('repos/{owner}/{repo}/missing')

  expect(calls).toEqual([['api', 'repos/acme/widgets/missing']])
  expect(res).toMatchObject({ ok: false, body: null, stderr: 'gh: Not Found (HTTP 404)' })
})

test('a conditional request sends If-None-Match, and a 304 has no body', () => {
  const { runner, calls } = answering('HTTP/2.0 304 Not Modified\nEtag: W/"abc"\n\n')
  const options: ApiOptions = { etag: 'W/"abc"' }

  const res = new Gh({ runner, repo: 'acme/widgets' }).api('repos/{owner}/{repo}/pulls', options)

  expect(calls[0]).toContain('If-None-Match: W/"abc"')
  expect(res).toMatchObject({ ok: true, status: 304, etag: 'W/"abc"', body: null })
})
