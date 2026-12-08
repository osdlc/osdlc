/**
 * Runs the detect-harness conformance suite's cases against this package.
 *
 * `packages/conformance/detect-harness/suite.json` is the family's suite, and
 * this package is its reference implementation. `conformance-write.ts` calls
 * {@link outcome} to write each case's `expect` or `error`, and
 * `conformance.test.ts` calls it to check them, so the two cannot drift.
 *
 * File-system cases (`detect`, `which`, `read_plugin`, `control_plane`) are
 * virtual trees: `files`, `dirs`, `links` and `executables` are written under
 * a fresh temporary root, `<root>` in any path or content stands for that
 * root, and every string of the result has the root replaced by `<root>`
 * again. The root has `home`, `project`, `system` and `bin` folders; `detect`
 * reads them as the home folder, the project, the system root and `PATH`.
 * An `executables` path is made executable; one that `files` does not write
 * is a stub script that prints `tool 1.2.3`. `read_plugin` and
 * `control_plane` read the plugin folder `<root>/plugin`.
 * The parsers' own words for malformed JSON and TOML differ between
 * languages, so `not valid JSON (...)` and `not valid TOML (...)` are compared
 * without the part in brackets.
 *
 * Thrown errors map to suite kinds by their message: see {@link errorKind}.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { AsyncCommandRunner, CommandResult } from '@osdlc/command-seam'

import type { DetectOptions, HarnessProvider, ProviderResult } from '../src/contract.ts'
import { detect, parseVersion, selectProviders } from '../src/detect.ts'
import { current } from '../src/current.ts'
import {
  argumentHintOf,
  frontmatterString,
  parseFrontmatter,
  splitFrontmatter,
} from '../src/frontmatter.ts'
import { harnessId, type BuiltinHarnessId } from '../src/harnesses.ts'
import {
  LOCATIONS,
  defaultSystemRoot,
  resolveBase,
  resolveBases,
  resolveConfigDir,
  resolveLocations,
  resolveTemplate,
  type LocationContext,
  type Scope,
} from '../src/locations.ts'
import { HarnessModelSchema } from '../src/model/schema.ts'
import { readPlugin } from '../src/model/derive.ts'
import { readClaudeControlPlane, readPluginControlPlane } from '../src/model/control-plane.ts'
import { harnessOfCommand, processRecordPath } from '../src/process.ts'
import { builtinProviders } from '../src/providers/index.ts'
import {
  codexHookHash,
  codexTrust,
  parseFlatHooks,
  parseNestedHooks,
  snakeEvent,
  type HookOrigin,
} from '../src/read/hooks.ts'
import { markActive, parseCodexMcp, parseJsonMcp, type McpOrigin } from '../src/read/mcp.ts'
import { redactArgs, redactUrl, stringRecord } from '../src/read/redact.ts'
import { SCOPE_RANK } from '../src/read/sources.ts'
import type { McpServer } from '../src/report.ts'
import { which } from '../src/which.ts'

export const SUITE_PATH = join(
  import.meta.dirname,
  '../../../conformance/detect-harness/suite.json',
)

export interface Case {
  name: string
  input: Record<string, unknown>
  platforms?: string[]
  /** Languages that do not run the case, each with its reason. */
  skip?: Record<string, string>
  expect?: unknown
  error?: { kind: string; message?: string }
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

export function readSuite(): Suite {
  return JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
}

/** The keys a case may set. */
export const CASE_KEYS = ['name', 'input', 'platforms', 'skip', 'expect', 'error']

const TREE = ['files', 'dirs', 'links', 'executables']

/** Every section this implementation runs, with the keys its `input` may hold. */
export const INPUT_KEYS: Record<string, string[]> = {
  detect: [...TREE, 'options', 'providers', 'builtins', 'runner', 'whichError'],
  which: [...TREE, 'binary', 'env', 'platform'],
  current: ['env'],
  harness_id: ['name'],
  select_providers: ['only', 'exclude'],
  parse_version: ['text'],
  locations: ['harness'],
  default_system_root: ['platform', 'env'],
  resolve_base: ['harness', 'name', 'ctx'],
  resolve_bases: ['harness', 'ctx'],
  resolve_config_dir: ['harness', 'ctx'],
  resolve_template: ['harness', 'template', 'ctx'],
  resolve_locations: ['harness', 'ctx'],
  harness_of_command: ['argv'],
  process_record_path: ['harness', 'pid', 'ctx'],
  redact_args: ['args'],
  redact_url: ['url'],
  string_record: ['value', 'redact'],
  parse_json_mcp: ['value', 'from', 'redact'],
  parse_codex_mcp: ['value', 'from', 'redact'],
  mark_active: ['servers', 'inactiveClaims'],
  parse_nested_hooks: ['value', 'from', 'codex'],
  parse_flat_hooks: ['value', 'from'],
  snake_event: ['event'],
  codex_hook_hash: ['event', 'group', 'hook'],
  codex_trust: ['state', 'keys', 'hash'],
  parse_frontmatter: ['text'],
  split_frontmatter: ['text'],
  argument_hint_of: ['fm'],
  frontmatter_string: ['value'],
  read_plugin: [...TREE, 'options'],
  control_plane: [...TREE, 'manifest', 'includeValues'],
  model_parse: ['model'],
}

/** Throws when `input` holds a key its section does not take. */
export function checkInput(section: string, input: Record<string, unknown>): void {
  const keys = INPUT_KEYS[section]
  if (keys === undefined) throw new Error(`unknown section ${section}`)
  const extra = Object.keys(input).filter((k) => !keys.includes(k))
  if (extra.length > 0) throw new Error(`${section}: unknown input keys ${extra.join(', ')}`)
}

/** What a case expects: a value, or an error kind. */
export type Outcome = { expect: unknown } | { error: { kind: string } }

type Json = Record<string, unknown>

/** The suite kind of an error a section throws. */
function errorKind(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  if (err instanceof Error && err.name === 'ZodError') return 'invalid_model'
  if (message.endsWith('needs a built-in harness')) return 'needs_harness'
  if (message.startsWith('unknown location base: ')) return 'unknown_base'
  if (message.startsWith('location base cycle at ')) return 'base_cycle'
  throw err
}

/** A virtual tree written to disk, and how to put its root back as `<root>`. */
interface Tree {
  root: string
  sub: (text: string) => string
  cleanup: () => void
}

function materialize(input: Json): Tree {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'detect-harness-conformance-')))
  const sub = (text: string): string => text.replaceAll('<root>', root)
  for (const d of ['home', 'project', 'system', 'bin', ...((input['dirs'] as string[]) ?? [])]) {
    mkdirSync(join(root, d), { recursive: true })
  }
  for (const [rel, content] of Object.entries((input['files'] as Record<string, string>) ?? {})) {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, sub(content))
  }
  // An executable that `files` does not write is a stub that prints a version.
  const files = (input['files'] as Record<string, string> | undefined) ?? {}
  for (const rel of (input['executables'] as string[]) ?? []) {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    if (!(rel in files)) writeFileSync(path, '#!/bin/sh\necho "tool 1.2.3"\n')
    chmodSync(path, 0o755)
  }
  for (const [rel, target] of Object.entries((input['links'] as Record<string, string>) ?? {})) {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(sub(target), path)
  }
  return { root, sub, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** Every string in `value` (keys too) with `root` written as `<root>`, and parse errors without the parser's words. */
function relativise(value: unknown, root: string): unknown {
  const text = (s: string): string =>
    s.replaceAll(root, '<root>').replace(/not valid (JSON|TOML) \(.*\)$/s, 'not valid $1')
  if (typeof value === 'string') return text(value)
  if (Array.isArray(value)) return value.map((v) => relativise(v, root))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), relativise(v, root)]))
  }
  return value
}

/** Drop `undefined` members, as the suite's JSON cannot hold them. */
function plain(value: unknown): unknown {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown)
}

function locationContext(raw: unknown): LocationContext {
  const c = (raw ?? {}) as Json
  return {
    home: (c['home'] as string | null | undefined) ?? null,
    env: (c['env'] as Record<string, string>) ?? {},
    platform: (c['platform'] as NodeJS.Platform | undefined) ?? 'linux',
    ...(c['systemRoot'] !== undefined ? { systemRoot: c['systemRoot'] as string } : {}),
    ...(c['projectRoot'] !== undefined ? { projectRoot: c['projectRoot'] as string | null } : {}),
  }
}

const harnessOf = (input: Json): BuiltinHarnessId => input['harness'] as BuiltinHarnessId

/** A provider described as data: a fixed result, or an error. */
function dataProvider(raw: Json): HarnessProvider {
  return {
    id: raw['id'] as string,
    label: raw['label'] as string,
    kind: (raw['kind'] as 'parse' | 'exec' | undefined) ?? 'parse',
    binary: raw['binary'] as string | undefined,
    appBundles: raw['appBundles'] as string[] | undefined,
    collect: () => {
      if (typeof raw['error'] === 'string') throw new Error(raw['error'])
      return (raw['result'] ?? {}) as ProviderResult
    },
  }
}

async function runDetect(input: Json): Promise<unknown> {
  const tree = materialize(input)
  try {
    const opts = (input['options'] ?? {}) as Json
    const env: Record<string, string> = { PATH: join(tree.root, 'bin') }
    for (const [k, v] of Object.entries((opts['env'] as Record<string, string>) ?? {})) {
      env[k] = tree.sub(v)
    }
    const calls: unknown[] = []
    const runner = input['runner'] as Json | undefined
    const options: DetectOptions = {
      projectRoot: tree.sub((opts['projectRoot'] as string | undefined) ?? '<root>/project'),
      home: tree.sub((opts['home'] as string | undefined) ?? '<root>/home'),
      systemRoot: tree.sub((opts['systemRoot'] as string | undefined) ?? '<root>/system'),
      platform: (opts['platform'] as NodeJS.Platform | undefined) ?? 'linux',
      env,
      mode: (opts['mode'] as 'full' | 'project' | undefined) ?? 'full',
      only: opts['only'] as string[] | undefined,
      exclude: opts['exclude'] as string[] | undefined,
      binaries: opts['binaries'] as Record<string, string> | undefined,
      allowExec: (opts['allowExec'] as boolean | undefined) ?? false,
      readContents: (opts['readContents'] as boolean | undefined) ?? false,
      includeValues: (opts['includeValues'] as boolean | undefined) ?? false,
    }
    if (input['providers'] !== undefined) {
      const own = (input['providers'] as Json[]).map(dataProvider)
      options.providers = input['builtins'] === true ? [...builtinProviders, ...own] : own
    }
    if (typeof input['whichError'] === 'string') {
      const message = input['whichError']
      options.which = () => {
        throw new Error(message)
      }
    }
    if (runner !== undefined) {
      options.makeRunner = (binary: string): AsyncCommandRunner => ({
        binary,
        run: (argv, runOpts) => {
          calls.push({ binary, args: argv, cwd: runOpts.cwd ?? null })
          const result: CommandResult = {
            exitCode: (runner['exitCode'] as number | undefined) ?? 0,
            stdout: (runner['stdout'] as string | undefined) ?? '',
            stderr: (runner['stderr'] as string | undefined) ?? '',
            ...(runner['neverExited'] === true ? { neverExited: true } : {}),
          }
          return Promise.resolve(result)
        },
      })
    }
    const { generatedAt: _, ...catalog } = await detect(options)
    const out: Json = { catalog }
    if (runner !== undefined) out['calls'] = calls
    return relativise(plain(out), tree.root)
  } finally {
    tree.cleanup()
  }
}

function runWhich(input: Json): unknown {
  const tree = materialize(input)
  try {
    const env = Object.fromEntries(
      Object.entries((input['env'] as Record<string, string>) ?? {}).map(([k, v]) => [
        k,
        tree.sub(v),
      ]),
    )
    const found = which(
      tree.sub(input['binary'] as string),
      env,
      (input['platform'] as NodeJS.Platform | undefined) ?? 'linux',
      join(tree.root, 'project'),
    )
    return relativise(found, tree.root)
  } finally {
    tree.cleanup()
  }
}

function inTree(input: Json, run: (root: string) => unknown): unknown {
  const tree = materialize(input)
  try {
    return relativise(plain(run(join(tree.root, 'plugin'))), tree.root)
  } finally {
    tree.cleanup()
  }
}

/** A minimal server for `mark_active`: only `name`, `scope` and `active` matter. */
function stubServer(raw: Json): McpServer {
  return {
    name: raw['name'] as string,
    transport: 'stdio',
    command: null,
    args: [],
    env: {},
    url: null,
    headers: {},
    scope: raw['scope'] as Scope,
    origin: raw['scope'] as string,
    source: '/x',
    active: raw['active'] as boolean,
  }
}

const sections: Record<string, (input: Json) => unknown> = {
  detect: runDetect,
  which: runWhich,
  current: (i) => current((i['env'] as Record<string, string>) ?? {}),
  harness_id: (i) => harnessId(i['name'] as string) ?? null,
  select_providers: (i) =>
    selectProviders({
      only: i['only'] as string[] | undefined,
      exclude: i['exclude'] as string[] | undefined,
    }).map((p) => p.id),
  parse_version: (i) => parseVersion(i['text'] as string),
  locations: (i) => LOCATIONS[harnessOf(i)],
  default_system_root: (i) =>
    defaultSystemRoot(i['platform'] as NodeJS.Platform, (i['env'] as Record<string, string>) ?? {}),
  resolve_base: (i) => resolveBase(harnessOf(i), i['name'] as string, locationContext(i['ctx'])),
  resolve_bases: (i) => resolveBases(harnessOf(i), locationContext(i['ctx'])),
  resolve_config_dir: (i) => resolveConfigDir(harnessOf(i), locationContext(i['ctx'])),
  resolve_template: (i) =>
    resolveTemplate(
      (i['harness'] as BuiltinHarnessId | null) ?? null,
      i['template'] as string,
      locationContext(i['ctx']),
    ),
  resolve_locations: (i) => resolveLocations(harnessOf(i), locationContext(i['ctx'])),
  harness_of_command: (i) => harnessOfCommand(i['argv'] as string[]),
  process_record_path: (i) =>
    processRecordPath(harnessOf(i), i['pid'] as number, locationContext(i['ctx'])),
  redact_args: (i) => redactArgs(i['args'] as string[]),
  redact_url: (i) => redactUrl(i['url'] as string),
  string_record: (i) => stringRecord(i['value'], i['redact'] as boolean),
  parse_json_mcp: (i) =>
    parseJsonMcp(i['value'], i['from'] as McpOrigin, (i['redact'] as boolean | undefined) ?? true),
  parse_codex_mcp: (i) =>
    parseCodexMcp(i['value'], i['from'] as McpOrigin, (i['redact'] as boolean | undefined) ?? true),
  mark_active: (i) =>
    markActive(
      (i['servers'] as Json[]).map(stubServer),
      (s) => SCOPE_RANK[s.scope],
      (i['inactiveClaims'] as boolean | undefined) ?? true,
    ).map((s) => s.active),
  parse_nested_hooks: (i) => {
    const codex = i['codex'] as { state: Json; paths: string[] } | undefined
    return parseNestedHooks(
      i['value'],
      i['from'] as HookOrigin,
      codex === undefined
        ? undefined
        : (event, g, h, group, hook) =>
            codexTrust(
              codex.state,
              codex.paths.map((p) => `${p}:${snakeEvent(event)}:${g}:${h}`),
              codexHookHash(event, group, hook),
            ),
    )
  },
  parse_flat_hooks: (i) => parseFlatHooks(i['value'], i['from'] as HookOrigin),
  snake_event: (i) => snakeEvent(i['event'] as string),
  codex_hook_hash: (i) =>
    codexHookHash(i['event'] as string, i['group'] as Json, i['hook'] as Json),
  codex_trust: (i) => codexTrust(i['state'] as Json, i['keys'] as string[], i['hash'] as string),
  parse_frontmatter: (i) => parseFrontmatter(i['text'] as string),
  split_frontmatter: (i) => splitFrontmatter(i['text'] as string),
  argument_hint_of: (i) => argumentHintOf(i['fm'] as Json),
  frontmatter_string: (i) => frontmatterString(i['value']),
  read_plugin: (i) =>
    inTree(i, (root) => readPlugin(root, (i['options'] ?? {}) as Parameters<typeof readPlugin>[1])),
  control_plane: (i) =>
    inTree(i, (root) => {
      const options = { includeValues: (i['includeValues'] as boolean | undefined) ?? false }
      return i['manifest'] === undefined
        ? readClaudeControlPlane(root, options)
        : readPluginControlPlane(root, i['manifest'] as Json, options)
    }),
  model_parse: (i) => HarnessModelSchema.parse(i['model']),
}

/** What this package gives for one case. */
export async function outcome(section: string, input: Json): Promise<Outcome> {
  const run = sections[section]
  if (run === undefined) throw new Error(`unknown section ${section}`)
  try {
    return { expect: plain(await run(input)) }
  } catch (err) {
    return { error: { kind: errorKind(err) } }
  }
}
