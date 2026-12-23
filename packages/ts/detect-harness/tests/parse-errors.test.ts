/**
 * What a file that does not parse leaves in the report and on stderr: an error
 * that names the fault, and never the file's own text, which can hold a secret.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { parseFrontmatter } from '../src/frontmatter.ts'
import { jsonErrorMessage } from '../src/json.ts'
import { fixture, type Fixture } from './fixture.ts'

let f: Fixture

beforeEach(() => {
  f = fixture()
})

afterEach(() => {
  f.cleanup()
  vi.restoreAllMocks()
})

describe('a malformed file is not quoted', () => {
  test('JSON: an unexpected token next to an unquoted value', async () => {
    f.write(f.project, { '.mcp.json': '{"mcpServers":{"s":{"env":{"TOKEN":s3cr3t}}}}' })
    const r = await f.report('claude')
    const source = r.sources.find((s) => s.kind === 'mcp' && s.scope === 'project')!
    expect(source).toMatchObject({ status: 'error', error: 'not valid JSON (syntax error)' })
    expect(JSON.stringify(r)).not.toContain('s3cr')
  })

  test('JSON: a message that quotes nothing is kept, with its position', async () => {
    f.write(f.project, { '.mcp.json': '{"a": 1 "b": 2}' })
    const r = await f.report('claude')
    expect(r.diagnostics.map((d) => d.message).join()).toMatch(/not valid JSON \(.*position 8/)
    expect(jsonErrorMessage(new SyntaxError('Unexpected end of JSON input'))).toBe(
      'Unexpected end of JSON input',
    )
  })

  test('JSON: a message in words this package does not know is dropped', () => {
    expect(jsonErrorMessage(new SyntaxError("Bad value 's3cr3t'"))).toBe('syntax error')
  })

  test('TOML: the reason, line and column, without the lines around the error', async () => {
    f.write(f.home, {
      '.codex/config.toml': '[mcp_servers.s]\ncommand = "x"\nenv = { TOKEN = "s3cr3t" \n',
    })
    const r = await f.report('codex')
    const source = r.sources.find((s) => s.kind === 'config' && s.scope === 'user')!
    expect(source.status).toBe('error')
    expect(source.error).toMatch(/^not valid TOML \([^\n]+ at line \d+ column \d+\)$/)
    expect(JSON.stringify(r)).not.toContain('s3cr3t')
  })
})

describe('a file that parses is read', () => {
  test('TOML: an integer past 2^53 does not fail the whole file', async () => {
    f.write(f.home, {
      '.codex/config.toml': 'big = 9223372036854775807\n[mcp_servers.s]\ncommand = "x"\n',
    })
    const r = await f.report('codex')
    expect(r.diagnostics).toEqual([])
    expect(r.mcpServers.map((s) => s.name)).toEqual(['s'])
  })

  test('front matter: a YAML warning is not printed', () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(parseFrontmatter('---\nname: !secret x\n? [a, b]\n: c\n---\n')).toEqual({
      name: 'x',
      '[ a, b ]': 'c',
    })
    expect(warn).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })
})
