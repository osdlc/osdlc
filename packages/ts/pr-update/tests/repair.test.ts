/**
 * The repair presets and their prompt. No test starts a real agent: a preset is
 * planned (agent-call's `planCall`, which only builds the command line) or run
 * against a fake `callAgent`.
 */

import { afterEach, describe, expect, test, vi } from 'vitest'

import type { AgentCallSpec, AgentResult } from '@osdlc/agent-call'

import { KeyRing } from '@osdlc/agent-call'

import {
  REPAIR_AGENTS,
  REPAIR_KEY_VARS,
  agentRepair,
  planRepair,
  repairCallSpec,
  repairKeyRing,
  type CallAgent,
} from '../src/repair/agents.ts'
import { repairPrompt } from '../src/repair/prompt.ts'
import type { RepairRequest } from '../src/ports.ts'
import { forwarded } from './support-signal.ts'

vi.mock('@osdlc/command-seam', async (original) =>
  (await import('./support-signal.ts')).mockForwarding(original),
)

const request = (patch: Partial<RepairRequest> = {}): RepairRequest => ({
  kind: 'conflict',
  pr: 7,
  base: 'main',
  head: 'topic',
  worktree: '/work/tree',
  paths: ['a.ts', 'b/c.ts'],
  reason: 'unclaimed conflicts: a.ts (no resolver claims it)',
  ...patch,
})

describe('repairPrompt', () => {
  test('a rebase stop names the commit being replayed and the base', () => {
    const text = repairPrompt({
      ...request(),
      replaying: { sha: 'abcdef0123456789', subject: 'add the parser', onto: 'origin/main' },
    })
    expect(text).toContain('abcdef012345')
    expect(text).toContain('add the parser')
    expect(text).toContain('origin/main')
    expect(repairPrompt(request())).not.toContain('replaying commit')
  })

  test('names the PR, the branches, the paths and the reason', () => {
    const text = repairPrompt(request())
    expect(text).toContain('#7')
    expect(text).toContain('`topic`')
    expect(text).toContain('`main`')
    expect(text).toContain('- a.ts')
    expect(text).toContain('- b/c.ts')
    expect(text).toContain('no resolver claims it')
  })

  test('states the contract the executor checks', () => {
    const text = repairPrompt(request())
    expect(text).toMatch(/Do not commit/)
    expect(text).toMatch(/push/)
    expect(text).toMatch(/Leave no conflict markers/)
    expect(text).toMatch(/git diff --check/)
  })

  test('a failed verify gets its own task, not the merge one', () => {
    const text = repairPrompt(request({ kind: 'verify-failed', reason: 'verify `test` failed' }))
    expect(text).toContain('checks that must pass')
    expect(text).not.toContain('conflict markers and')
    expect(text).toContain('Files the update changed:')
  })
})

describe('the presets, planned and not run', () => {
  const expected: Record<(typeof REPAIR_AGENTS)[number], { binary: string; has: string[] }> = {
    claude: { binary: 'claude', has: ['--permission-mode', 'acceptEdits'] },
    codex: { binary: 'codex', has: ['exec', '--sandbox', 'workspace-write'] },
    cursor: { binary: 'agent', has: ['-p', '--trust'] },
    pi: { binary: 'pi', has: ['--tools', 'read,grep,find,ls,edit,write'] },
  }

  test.each([...REPAIR_AGENTS])(
    'AC-6: %s plans one edit-allowed, no-prompt call in the worktree',
    (agent) => {
      const planned = planRepair(agent, request(), { model: 'some-model', timeoutSeconds: 90 })
      const want = expected[agent]
      expect(planned.argv[0]).toBe(want.binary)
      for (const arg of want.has) expect(planned.argv).toContain(arg)
      // Never a mode that bypasses permission checks: edits, no shell, no prompts.
      expect(planned.argv.join(' ')).not.toMatch(/dangerously|bypass|--force|yolo/)
      expect(planned.cwd).toBe('/work/tree')
      expect(planned.argv).toContain('some-model')
      expect(planned.spec.timeoutMs).toBe(90_000)
      // The prompt travels to the CLI (stdin for all four), and it is the shared one.
      expect(planned.stdin).toBe(repairPrompt(request()))
    },
  )

  test('every agent runs without the host tokens', () => {
    for (const agent of REPAIR_AGENTS) {
      const planned = planRepair(agent, request())
      for (const k of [
        'GH_TOKEN',
        'GITHUB_TOKEN',
        'GH_ENTERPRISE_TOKEN',
        'GITHUB_ENTERPRISE_TOKEN',
      ]) {
        expect(planned.env[k], `${agent} ${k}`).toBe('')
      }
    }
  })

  test('claude does not load the branch project settings, hooks or MCP servers', () => {
    const argv = planRepair('claude', request()).argv
    const at = argv.indexOf('--setting-sources')
    expect(argv[at + 1]).toBe('user')
    expect(argv).toContain('--mcp-config')
    expect(argv).toContain('--strict-mcp-config')
    // The other agents have no such flag in agent-call.
    expect(planRepair('codex', request()).argv).not.toContain('--setting-sources')
  })

  test("the agent inherits none of git's repository variables, such as a hook's GIT_DIR", () => {
    expect(repairCallSpec(request()).unsetEnv).toEqual(
      expect.arrayContaining(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']),
    )
  })

  test('no model and no timeout leave both unset', () => {
    const spec = repairCallSpec(request())
    expect(spec.model).toBeUndefined()
    expect(spec.timeoutMs).toBeUndefined()
    expect(spec.permissions).toEqual({ mode: 'edits' })
  })
})

describe('agentRepair result mapping', () => {
  const result = (patch: Partial<AgentResult>): AgentResult =>
    ({
      ok: true,
      text: '',
      exitCode: 0,
      durationMs: 1,
      ...patch,
    }) as AgentResult

  const run = (res: AgentResult) => {
    const calls: { name: string; cwd: string | undefined }[] = []
    const fake: CallAgent = async (adapter, spec) => {
      calls.push({ name: adapter.name, cwd: spec.cwd })
      return res
    }
    return { repair: agentRepair('claude', {}, fake), calls }
  }

  test('a clean exit is ok, and the last line of the final text is the note', async () => {
    const { repair, calls } = run(
      result({ text: 'Looked at it.\n\nResolved a.ts by keeping both.\n' }),
    )
    expect(await repair(request())).toEqual({ ok: true, note: 'Resolved a.ts by keeping both.' })
    expect(calls).toEqual([{ name: 'claude', cwd: '/work/tree' }])
  })

  test('a failed call is not ok, and says why when the agent said nothing', async () => {
    const { repair } = run(
      result({ ok: false, error: { reason: 'timeout', detail: 'killed after 90s' } }),
    )
    const res = await repair(request())
    expect(res.ok).toBe(false)
    expect(res.note).toContain('timeout')
  })

  test('a failed call keeps what the agent last said', async () => {
    const { repair } = run(result({ ok: false, text: 'I cannot resolve this.' }))
    expect(await repair(request())).toEqual({ ok: false, note: 'I cannot resolve this.' })
  })

  test('a call agent-call refuses to plan reads as giving up, not a throw', async () => {
    const repair = agentRepair('codex', {}, async () => {
      throw new Error('cannot plan')
    })
    const res = await repair(request())
    expect(res.ok).toBe(false)
    expect(res.note).toContain('cannot plan')
  })
})

describe('agentRepair with several API keys', () => {
  /** A fake agent: `bad` is rejected, `spent` is out of credit, any other key works. */
  const keyed = () => {
    const used: (string | undefined)[] = []
    const fake: CallAgent = async (_adapter, spec) => {
      const key = spec.env?.['ANTHROPIC_API_KEY']
      used.push(key)
      if (key === 'bad' || key === 'spent') {
        return {
          ok: false,
          text: 'Invalid API key · Fix external API key',
          error: {
            reason: 'nonzero-exit',
            detail: 'exit 1',
            cause: { kind: key === 'bad' ? 'auth' : 'quota' },
          },
        } as AgentResult
      }
      return { ok: true, text: `fixed with ${key}` } as AgentResult
    }
    return { fake, used }
  }

  test('the key variable is read as a list, and pi has none', () => {
    expect(REPAIR_KEY_VARS).toEqual({
      claude: 'ANTHROPIC_API_KEY',
      codex: 'CODEX_API_KEY',
      cursor: 'CURSOR_API_KEY',
    })
    const ring = repairKeyRing('claude', { ANTHROPIC_API_KEY: ' k1, k2\n' })
    expect(ring?.variable).toBe('ANTHROPIC_API_KEY')
    expect(ring?.size).toBe(2)
    expect(repairKeyRing('claude', { ANTHROPIC_API_KEY: ' ' })).toBeNull()
    expect(repairKeyRing('claude', {})).toBeNull()
    expect(repairKeyRing('pi', { ANTHROPIC_API_KEY: 'k1' })).toBeNull()
  })

  test('a dead key is passed over with a notice, and not tried on the next repair', async () => {
    const { fake, used } = keyed()
    const notices: string[] = []
    const repair = agentRepair(
      'claude',
      {
        keys: new KeyRing('ANTHROPIC_API_KEY', ['bad', 'spent', 'good']),
        notice: (l) => notices.push(l),
      },
      fake,
    )
    expect(await repair(request())).toEqual({ ok: true, note: 'fixed with good' })
    expect(await repair(request())).toEqual({ ok: true, note: 'fixed with good' })
    expect(used).toEqual(['bad', 'spent', 'good', 'good'])
    expect(notices).toEqual([
      'repair (claude): key 1 in ANTHROPIC_API_KEY failed authentication; remove it from the secret',
      'repair (claude): key 2 in ANTHROPIC_API_KEY is out of credit or quota',
    ])
    // The keys themselves are never shown.
    expect(notices.join('\n')).not.toMatch(/bad|spent|good/)
  })

  test('every key dead: the note says so, and later repairs run nothing', async () => {
    const { fake, used } = keyed()
    const repair = agentRepair(
      'claude',
      { keys: new KeyRing('ANTHROPIC_API_KEY', ['bad', 'spent']) },
      fake,
    )
    const first = await repair(request())
    expect(first).toEqual({
      ok: false,
      note: 'claude: no key in ANTHROPIC_API_KEY works: 1 failed authentication, 1 out of credit or quota',
    })
    expect(await repair(request())).toEqual(first)
    expect(used).toEqual(['bad', 'spent'])
  })

  test('one key that is rejected is named as the key', async () => {
    const { fake } = keyed()
    const repair = agentRepair('claude', { keys: new KeyRing('ANTHROPIC_API_KEY', ['bad']) }, fake)
    expect(await repair(request())).toEqual({
      ok: false,
      note: 'claude: the key in ANTHROPIC_API_KEY failed authentication',
    })
  })

  test('all keys rejected, or all out of credit', async () => {
    const { fake } = keyed()
    const auth = agentRepair(
      'claude',
      { keys: new KeyRing('ANTHROPIC_API_KEY', ['bad', 'bad']) },
      fake,
    )
    expect((await auth(request())).note).toBe(
      'claude: all 2 keys in ANTHROPIC_API_KEY failed authentication',
    )
    const quota = agentRepair(
      'claude',
      { keys: new KeyRing('ANTHROPIC_API_KEY', ['spent', 'spent']) },
      fake,
    )
    expect((await quota(request())).note).toBe(
      'claude: all 2 keys in ANTHROPIC_API_KEY are out of credit or quota',
    )
  })

  test('a run that succeeded is ok even if a repair beside it used up the ring', async () => {
    const ring = new KeyRing('ANTHROPIC_API_KEY', ['good'])
    const repair = agentRepair('claude', { keys: ring }, async () => {
      // Another repair, running at the same time, finds the same key out of credit.
      ring.retire(1, 'quota')
      return { ok: true, text: 'fixed' } as AgentResult
    })
    expect(await repair(request())).toEqual({ ok: true, note: 'fixed' })
  })

  test('with no ring the spec is passed on with no key of its own', async () => {
    const { fake, used } = keyed()
    await agentRepair('claude', { keys: null }, fake)(request())
    expect(used).toEqual([undefined])
  })
})

describe('one session for the stops of a PR', () => {
  /** A fake agent that names `ids` in turn as its session. */
  const agent = (ids: (string | undefined)[]) => {
    const specs: AgentCallSpec[] = []
    const fake: CallAgent = async (_adapter, spec) => {
      specs.push(spec)
      return { ok: true, text: 'fixed', sessionId: ids[specs.length - 1] } as AgentResult
    }
    return { fake, specs }
  }
  const A = { session: { id: '11111111-1111-4111-8111-111111111111' } }
  const B = { session: { id: '22222222-2222-4222-8222-222222222222' } }

  test('the first stop pins the id, later ones resume what the agent named, per PR', async () => {
    const { fake, specs } = agent(['thread-a', 'thread-a', 'thread-b'])
    const repair = agentRepair('codex', { keys: null }, fake)
    expect(await repair(request(A))).toEqual({ ok: true, note: 'fixed', session: 'thread-a' })
    await repair(request(A))
    await repair(request(B))
    expect(specs.map((s) => s.session)).toEqual([
      { id: A.session.id },
      { resume: 'thread-a' },
      { id: B.session.id },
    ])
  })

  test('an agent that names no session gets a new one each time, with one notice', async () => {
    const { fake, specs } = agent([])
    const notices: string[] = []
    const repair = agentRepair('pi', { keys: null, notice: (l) => notices.push(l) }, fake)
    expect(await repair(request(A))).toEqual({ ok: true, note: 'fixed' })
    await repair(request(A))
    expect(specs.every((s) => s.session?.resume === undefined)).toBe(true)
    expect(notices).toEqual([
      'repair (pi): the agent named no session to resume, so each stop gets a new one',
    ])
  })

  test('the next key after a refused one does not reuse the id', async () => {
    const ids: (string | undefined)[] = []
    const fake: CallAgent = async (_adapter, spec) => {
      ids.push(spec.session?.id)
      return ids.length === 1
        ? ({
            ok: false,
            text: '',
            error: { reason: 'nonzero-exit', detail: 'exit 1', cause: { kind: 'auth' } },
          } as AgentResult)
        : ({ ok: true, text: 'fixed', sessionId: spec.session?.id } as AgentResult)
    }
    const keys = new KeyRing('ANTHROPIC_API_KEY', ['bad', 'good'])
    const res = await agentRepair('claude', { keys }, fake)(request(A))
    expect(ids[0]).toBe(A.session.id)
    expect(ids[1]).not.toBe(ids[0])
    expect(res.session).toBe(ids[1])
  })

  test('without one, no session log is kept', () => {
    expect(repairCallSpec(request()).session).toEqual({ persist: false })
  })
})

describe('a handed-over rebase', () => {
  const handoff = { maxStops: 3, env: { GIT_EDITOR: 'true', GH_TOKEN: 'leaked' } }

  test('claude may run only the git commands that finish it, without the host tokens', () => {
    const spec = repairCallSpec(request({ handoff }), {}, 'claude')
    expect(spec.permissions).toEqual({
      mode: 'edits',
      allowTools: ['Bash(git add *)', 'Bash(git rm *)', 'Bash(git rebase --continue)'],
    })
    expect(spec.env).toMatchObject({ GIT_EDITOR: 'true', GH_TOKEN: '' })
  })

  test('the prompt asks for the whole rebase, and names the cap', () => {
    const text = repairPrompt(request({ handoff }))
    expect(text).toContain('`git rebase --continue`')
    expect(text).toContain('more than 3 commit(s)')
    expect(text).toContain('Keep every commit')
    expect(text).not.toContain('The caller stages and commits')
  })

  test('an agent that cannot run git there is never started', async () => {
    const fake: CallAgent = async () => {
      throw new Error('started')
    }
    for (const agent of ['codex', 'cursor', 'pi'] as const) {
      expect(await agentRepair(agent, { keys: null }, fake)(request({ handoff }))).toEqual({
        ok: false,
        note: `${agent}: cannot be given a rebase to finish`,
      })
    }
  })
})

describe('agentRepair after a forwarded signal', () => {
  const ok = { ok: true, text: 'done', exitCode: 0, durationMs: 1 } as AgentResult
  afterEach(() => {
    forwarded.signal = undefined
  })

  test('starts no agent once the host is stopping', async () => {
    forwarded.signal = 'SIGINT'
    let called = false
    const fake: CallAgent = async () => {
      called = true
      return ok
    }
    const res = await agentRepair('claude', {}, fake)(request())
    expect(called).toBe(false)
    expect(res.ok).toBe(false)
    expect(res.note).toContain('interrupted')
  })

  test('a signal during a clean agent run still fails the repair', async () => {
    const fake: CallAgent = async () => {
      forwarded.signal = 'SIGTERM'
      return ok
    }
    const res = await agentRepair('claude', {}, fake)(request())
    expect(res.ok).toBe(false)
    expect(res.note).toContain('interrupted')
  })

  test('runs the agent when no signal was forwarded', async () => {
    const fake: CallAgent = async () => ok
    expect((await agentRepair('claude', {}, fake)(request())).ok).toBe(true)
  })
})
