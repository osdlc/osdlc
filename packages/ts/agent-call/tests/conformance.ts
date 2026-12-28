/**
 * Runs the agent-call conformance suite's cases against this package.
 *
 * The suite is `packages/conformance/agent-call/`, one file per section
 * (`packages/conformance/agent-call/plan.json` and so on), and this package is
 * its reference implementation. `conformance-write.ts` calls {@link run} to
 * write each case's `expect` or `error`, and `conformance.test.ts` calls it
 * to check them, so the two cannot drift.
 *
 * It loads the built `dist/` (its sources import `./x.js`, which Node cannot
 * run as TypeScript), so run `pnpm --filter @osdlc/agent-call build` first.
 *
 * Reset times are read at a pinned `now` (`PINNED_NOW`) in UTC: this module
 * sets `process.env.TZ` before anything reads a date.
 *
 * An error this package throws untyped becomes a snake_case kind here (see
 * `errorKind`). The suite README lists the mapping.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { antigravityAdapter } from '../dist/adapters/antigravity.js'
import { claudeAdapter, claudePluginArgv, claudeResumeFlag } from '../dist/adapters/claude.js'
import { codexAdapter } from '../dist/adapters/codex.js'
import { copilotAdapter } from '../dist/adapters/copilot.js'
import { cursorAdapter } from '../dist/adapters/cursor.js'
import { mapCursorTool } from '../dist/adapters/cursor-permissions.js'
import { customAdapter } from '../dist/adapters/custom.js'
import { deepseekAdapter } from '../dist/adapters/deepseek.js'
import { droidAdapter } from '../dist/adapters/droid.js'
import { opencodeAdapter } from '../dist/adapters/opencode.js'
import { piAdapter } from '../dist/adapters/pi.js'
import { qwenAdapter } from '../dist/adapters/qwen.js'
import { templateAdapter, templateRefusal } from '../dist/adapters/template.js'
import type { AgentAdapter, RawProcessOutput } from '../dist/adapters/types.js'
import { containedPath } from '../dist/cli/contain.js'
import { UsageError } from '../dist/cli/errors.js'
import { parseInputs } from '../dist/cli/inputs.js'
import { explainText, main, strictViolations } from '../dist/cli/main.js'
import { parseSpecText, resolveCall, substitute } from '../dist/cli/spec-file.js'
import type { RunFile } from '../dist/cli/spec-file.js'
import { assistantText, CONVERSATION_SCHEMA, toolCalls } from '../dist/conversation.js'
import type { Conversation } from '../dist/conversation.js'
import { BASELINE_ENV, buildChildEnv, envPolicyLines, missingPathReason } from '../dist/env.js'
import { classifyFailure } from '../dist/failure.js'
import type { FailureCause } from '../dist/failure.js'
import { callWithKeys, KeyRing, parseKeyList } from '../dist/keys.js'
import { sessionIdFromArgv } from '../dist/session-argv.js'
import {
  CLAUDE_HOOK_EVENTS,
  claudeHookSettings,
  claudeResumeArgv,
  claudeSessionArgv,
  hasInteractiveArgv,
  interactiveArgv,
} from '../dist/interactive.js'
import type { InteractiveSpec } from '../dist/interactive.js'
import { modelArgs, modelArgsRefusal } from '../dist/model-args.js'
import type { ModelChoice } from '../dist/model-args.js'
import { EFFORT_LEVELS } from '../dist/models.js'
import { parseOutput } from '../dist/parse.js'
import { TMP_TOKEN } from '../dist/plan.js'
import type { CapabilityNote } from '../dist/plan.js'
import { editedContent, ProjectFileError } from '../dist/project-files.js'
import { BUILTIN_AGENTS, detectRule, versionLine } from '../dist/registry.js'
import { assembleResult, callAgent } from '../dist/run.js'
import type { AgentResult } from '../dist/run.js'
import type { AgentCallSpec, AgentName, OutputFormat } from '../dist/spec.js'
import { StreamCollector } from '../dist/spawn.js'

process.env.TZ = 'UTC'

/** The suite's directory, by its path in the repository: `packages/conformance/agent-call/`. */
export const SUITE_DIR = join(import.meta.dirname, '../../../conformance/agent-call')

/** The time every reset time is read against, unless a case names its own. */
export const PINNED_NOW = '2026-10-07T12:00:00.000Z'

export interface Case {
  name: string
  input: Record<string, unknown>
  expect?: unknown
  error?: { kind: string; message?: string }
  platforms?: string[]
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

/** What a case gives: a value, or an error of a kind. */
export type Outcome = { expect: unknown } | { error: { kind: string; message?: string } }

export const CASE_KEYS = ['name', 'input', 'expect', 'error', 'platforms', 'skip']

/** One suite file: it holds one section, named as the file is. */
export function readSections(): Map<string, { name: string; path: string; suite: Suite }> {
  const files = new Map<string, { name: string; path: string; suite: Suite }>()
  for (const file of readdirSync(SUITE_DIR).sort()) {
    if (!file.endsWith('.json')) continue
    const path = join(SUITE_DIR, file)
    const name = file.slice(0, -'.json'.length)
    files.set(name, { name, path, suite: JSON.parse(readFileSync(path, 'utf8')) as Suite })
  }
  return files
}

/** A value as JSON holds it: `undefined` dropped, as `JSON.stringify` does. */
function json(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value))
}

const FACTORIES: Record<string, (options: never) => AgentAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  antigravity: antigravityAdapter,
  opencode: opencodeAdapter,
  copilot: copilotAdapter,
  pi: piAdapter,
  qwen: qwenAdapter,
  droid: droidAdapter,
  cursor: cursorAdapter,
  deepseek: deepseekAdapter,
}

/** A built-in adapter with its factory's own options (`trustWorkspace`, `version`). */
function adapter(input: Record<string, unknown>): AgentAdapter {
  const factory = FACTORIES[input['agent'] as string]
  if (factory === undefined) throw new Error(`no built-in agent ${String(input['agent'])}`)
  return factory((input['options'] ?? {}) as never)
}

/** The snake_case kind of an error this package throws, and its message. */
function errorKind(err: unknown): { kind: string; message: string } {
  const message = err instanceof Error ? err.message : String(err)
  if (err instanceof UsageError) return { kind: 'usage_error', message }
  if (err instanceof ProjectFileError) return { kind: 'not_a_json_object', message }
  if (err instanceof RangeError && message.startsWith('maxOutputBytes')) {
    return { kind: 'invalid_max_output_bytes', message }
  }
  if (/: promptVia 'argv' needs a \{prompt\} slot/.test(message)) {
    return { kind: 'needs_prompt_slot', message }
  }
  if (/: promptVia 'stdin' cannot have a \{prompt\} slot/.test(message)) {
    return { kind: 'prompt_slot_on_stdin', message }
  }
  // A template whose slots do not fit the spec's model or effort refuses at plan time.
  if (/^[^:]*: its headless template/.test(message)) return { kind: 'template_refused', message }
  if (/: permissions\.locked /.test(message)) return { kind: 'locked_refused', message }
  if (message.endsWith('has no interactive launch'))
    return { kind: 'no_interactive_launch', message }
  // `modelArgs` throws the text `modelArgsRefusal` gives.
  if (/^tool '[^']*' has no model or effort flags wired/.test(message)) {
    return { kind: 'model_args_refused', message }
  }
  throw err
}

async function outcome(f: () => unknown): Promise<Outcome> {
  try {
    return { expect: json(await f()) }
  } catch (err) {
    return { error: errorKind(err) }
  }
}

/** A parser that throws is the `parse_error` kind, with its message. */
async function parsing(f: () => unknown): Promise<Outcome> {
  try {
    return { expect: json(f()) }
  } catch (err) {
    return { error: { kind: 'parse_error', message: (err as Error).message } }
  }
}

/** A scratch directory holding `files` (path to text) and `symlinks` (path to target). */
function scratch(input: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-call-conformance-'))
  for (const [path, text] of Object.entries((input['files'] ?? {}) as Record<string, string>)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  for (const [path, target] of Object.entries(
    (input['symlinks'] ?? {}) as Record<string, string>,
  )) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    symlinkSync(
      target.replaceAll('<dir>', () => dir),
      join(dir, path),
    )
  }
  return dir
}

/**
 * Node's text for a failed file operation, such as `ENOENT: no such file or
 * directory, open '/x'`. Each implementation writes its own platform text as
 * `<os error>`.
 */
const OS_ERROR = /\bE[A-Z]+: [^,\n]*, [a-z]+(?: '[^'\n]*')?/g

/**
 * Runs `f` in a scratch directory and writes its path as `<dir>`, and an
 * operating-system error text as `<os error>`, in the outcome.
 */
async function inScratch(
  input: Record<string, unknown>,
  f: (dir: string) => unknown,
): Promise<Outcome> {
  const dir = scratch(input)
  try {
    const result = await outcome(() => f(dir))
    const text = JSON.stringify(result).replace(OS_ERROR, '<os error>').replaceAll(dir, '<dir>')
    return JSON.parse(text) as Outcome
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function spec(input: Record<string, unknown>): AgentCallSpec {
  return input['spec'] as AgentCallSpec
}

function raw(input: Record<string, unknown>): RawProcessOutput {
  return input['raw'] as RawProcessOutput
}

function nowOf(input: Record<string, unknown>): Date {
  return new Date((input['now'] as string | undefined) ?? PINNED_NOW)
}

const CONSTANTS: Record<string, () => unknown> = {
  BUILTIN_AGENTS: () => BUILTIN_AGENTS,
  EFFORT_LEVELS: () => EFFORT_LEVELS,
  BASELINE_ENV: () => BASELINE_ENV,
  TMP_TOKEN: () => TMP_TOKEN,
  CONVERSATION_SCHEMA: () => CONVERSATION_SCHEMA,
  CLAUDE_HOOK_EVENTS: () => CLAUDE_HOOK_EVENTS,
}

const CUSTOM_ARGS: Record<string, (spec: AgentCallSpec, prompt: string) => string[]> = {
  positional: (_spec, prompt) => [prompt],
  flag: (_spec, prompt) => ['-p', prompt],
  model: (spec, prompt) => (spec.model === undefined ? [prompt] : ['--model', spec.model, prompt]),
  none: () => [],
}

const SECTIONS: Record<string, (input: Record<string, unknown>) => Promise<Outcome>> = {
  plan: (input) => outcome(() => adapter(input).plan(spec(input))),

  parse_result: (input) => {
    const a = adapter(input)
    const planned = a.plan(spec(input))
    return parsing(() => a.parseResult(planned, raw(input)))
  },

  to_conversation: (input) => {
    const a = adapter(input)
    const planned = a.plan(spec(input))
    return parsing(() => a.toConversation?.(planned, raw(input)) ?? null)
  },

  parse_output: (input) =>
    outcome(() =>
      parseOutput(
        input['agent'] as string as never,
        input['stdout'] as string,
        input['format'] as OutputFormat,
        {
          ...(input['stderr'] === undefined ? {} : { stderr: input['stderr'] as string }),
          ...(input['exitCode'] === undefined
            ? {}
            : { exitCode: input['exitCode'] as number | null }),
          ...(input['schema'] === undefined
            ? {}
            : { schema: input['schema'] as Record<string, unknown> }),
        },
      ),
    ),

  classify_failure: (input) =>
    outcome(
      () =>
        classifyFailure(
          input['agent'] as AgentName,
          input['output'] as { stdout: string; stderr: string; exitCode: number | null },
          { now: nowOf(input) },
        ) ?? null,
    ),

  assemble_result: (input) => {
    const a = adapter(input)
    const s = spec(input)
    const planned = a.plan(s)
    return outcome(() =>
      assembleResult(a, planned, raw(input), {
        timeoutMs: s.timeoutMs,
        maxOutputBytes: s.maxOutputBytes,
        captureConversation: input['captureConversation'] === true,
        classify: { now: nowOf(input) },
      }),
    )
  },

  call_agent_refusal: (input) =>
    outcome(() => callAgent(adapter(input), spec(input), { signal: AbortSignal.abort() })),

  model_args: (input) =>
    outcome(() => {
      const tool = input['tool'] as string
      const choice = input['choice'] as ModelChoice
      const refusal = modelArgsRefusal(tool, choice)
      return { refusal, argv: refusal === null ? modelArgs(tool, choice) : null }
    }),

  template: (input) =>
    outcome(() =>
      templateAdapter(input['options'] as Parameters<typeof templateAdapter>[0]).plan(spec(input)),
    ),

  template_refusal: (input) =>
    outcome(() => templateRefusal(input['args'] as string[], input['choice'] as ModelChoice)),

  custom_plan: (input) =>
    outcome(() => {
      const options = input['options'] as Record<string, unknown>
      return customAdapter({
        ...options,
        name: options['name'] as string,
        args: CUSTOM_ARGS[input['args'] as string]!,
      }).plan(spec(input))
    }),

  interactive_argv: (input) =>
    outcome(() => {
      const tool = input['tool'] as string
      return {
        has: hasInteractiveArgv(tool),
        argv: interactiveArgv(tool, input['spec'] as InteractiveSpec),
      }
    }),

  claude_helpers: (input) =>
    outcome(() => {
      switch (input['op']) {
        case 'sessionArgv':
          return claudeSessionArgv(input['flags'] as never)
        case 'resumeArgv':
          return claudeResumeArgv(input['id'] as string, input['flags'] as never)
        case 'hookSettings':
          return claudeHookSettings(input['command'] as string)
        case 'pluginArgv':
          return claudePluginArgv(input['plugins'] as never)
        case 'resumeFlag':
          return claudeResumeFlag(input['id'] as string)
        default:
          throw new Error(`unknown op ${String(input['op'])}`)
      }
    }),

  session_id_from_argv: (input) =>
    outcome(() => sessionIdFromArgv(input['tool'] as string, input['argv'] as string[])),

  parse_key_list: (input) => outcome(() => parseKeyList(input['value'] as string | null)),

  key_ring: (input) =>
    outcome(async () => {
      const ring = new KeyRing(input['variable'] as string, input['keys'] as string[])
      const specEnv = input['specEnv'] as Record<string, string> | undefined
      const out: unknown[] = []
      for (const runs of input['calls'] as (FailureCause | 'failed' | null)[][]) {
        const queue = [...runs]
        const envs: Record<string, string>[] = []
        const call = await callWithKeys(
          ring,
          { prompt: 'x', ...(specEnv === undefined ? {} : { env: specEnv }) },
          async (s) => {
            envs.push({ ...s.env })
            if (queue.length === 0) throw new Error('a run the case did not list')
            return fakeResult(queue.shift()!)
          },
        )
        out.push({
          envs,
          position: call.position,
          passedOver: call.passedOver,
          exhausted: call.exhausted,
          ok: call.result?.ok ?? null,
          lastCause: call.result?.error?.cause ?? null,
        })
      }
      return out
    }),

  constants: (input) => outcome(() => CONSTANTS[input['name'] as string]!()),

  adapter_command: (input) =>
    outcome(() => {
      const a = adapter(input)
      return { name: a.name, binary: a.binary, command: a.command ?? null }
    }),

  child_env: (input) =>
    outcome(() => {
      const tmp = input['tmpDir'] as string | undefined
      return buildChildEnv(
        input['parent'] as Record<string, string>,
        spec(input),
        input['plannedEnv'] as Record<string, string>,
        (v) => (tmp === undefined ? v : v.replaceAll(TMP_TOKEN, () => tmp)),
        input['windows'] as boolean,
      )
    }),

  missing_path: (input) =>
    outcome(
      () =>
        missingPathReason(
          input['binary'] as string,
          spec(input),
          input['env'] as Record<string, string>,
          input['windows'] as boolean,
        ) ?? null,
    ),

  env_policy_lines: (input) => outcome(() => envPolicyLines(spec(input))),

  conversation_helpers: (input) =>
    outcome(() => {
      const conversation = input['conversation'] as Conversation
      return { assistantText: assistantText(conversation), toolCalls: toolCalls(conversation) }
    }),

  cursor_tool_map: (input) =>
    outcome(() => mapCursorTool(input['entry'] as string, input['kind'] as 'allow' | 'deny')),

  project_file_content: (input) =>
    outcome(() => {
      const edit = cursorAdapter().plan(spec(input)).projectFiles?.[0]
      if (edit === undefined) return null
      return editedContent(edit, (input['original'] as string | null) ?? undefined)
    }),

  output_cap: (input) =>
    outcome(() => {
      const emitted: string[] = []
      const collector = new StreamCollector((input['cap'] as number | null) ?? undefined, (text) =>
        emitted.push(text),
      )
      const passed = (input['chunks'] as string[]).map((hex) =>
        collector.push(Buffer.from(hex, 'hex')),
      )
      collector.end()
      return { text: collector.text, capped: collector.capped, emitted, passed }
    }),

  detect_rule: async (input) => {
    const own = input['own'] as string | null
    const fallback = input['fallback'] as string | null
    return outcome(() =>
      detectRule(adapter(input), own === null ? undefined : versionLine(own), async () =>
        fallback === null ? undefined : versionLine(fallback),
      ),
    )
  },

  cli_spec_file: async (input) => {
    const o = await outcome(() => parseSpecText(input['text'] as string, input['ext'] as string))
    // The parser's own message differs between implementations: compare the kind only.
    if ('error' in o && o.error.message?.startsWith('cannot parse spec: ') === true) {
      return { error: { kind: o.error.kind } }
    }
    return o
  },

  substitute: (input) =>
    outcome(() =>
      substitute(
        input['text'] as string,
        new Map(
          Object.entries(input['inputs'] as Record<string, string>).map(([k, v]) => [
            k,
            { value: v },
          ]),
        ),
      ),
    ),

  parse_inputs: (input) =>
    inScratch(input, (dir) =>
      Object.fromEntries(parseInputs(input['args'] as string[], dir).entries()),
    ),

  resolve_call: (input) =>
    inScratch(input, (dir) => {
      const inputs = parseInputs((input['inputs'] ?? []) as string[], dir)
      return resolveCall(input['run'] as RunFile, dir, inputs)
    }),

  contained_path: (input) => inScratch(input, (dir) => containedPath(dir, input['path'] as string)),

  explain_text: (input) =>
    outcome(() =>
      explainText(
        adapter(input).plan(spec(input)),
        (input['unsupported'] ?? []) as { field: string; detail: string }[],
      ),
    ),

  strict_violations: (input) => outcome(() => strictViolations(input['notes'] as CapabilityNote[])),

  cli_main: (input) =>
    inScratch(input, async (dir) => {
      let stdout = ''
      let stderr = ''
      const exitCode = await main(input['args'] as string[], {
        cwd: dir,
        stdout: (t) => (stdout += t),
        stderr: (t) => (stderr += t),
        signal: new AbortController().signal,
      })
      return { exitCode, stdout, stderr }
    }),
}

/** A run's result as `callWithKeys` reads it: success, a failure with no cause, or one with a cause. */
function fakeResult(run: FailureCause | 'failed' | null): AgentResult {
  if (run === null) return { ok: true } as AgentResult
  const cause = run === 'failed' ? {} : { cause: run }
  return { ok: false, error: { reason: 'nonzero-exit', detail: 'x', ...cause } } as AgentResult
}

/** The sections this package runs. */
export const SECTION_NAMES = Object.keys(SECTIONS)

/** Runs one case of a section. */
export async function run(section: string, input: Record<string, unknown>): Promise<Outcome> {
  const runner = SECTIONS[section]
  if (runner === undefined) throw new Error(`no runner for section ${section}`)
  return runner(input)
}
