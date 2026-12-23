/**
 * The settings screen: what it shows, and the edits its keys make.
 *
 * Values come from the session, which reads them as `way config` does, so
 * the screen, `way config` and the web view show the same answer. Edits go
 * through `session.saveSetting`, which picks the file with `settingLayer`,
 * the rule the web view uses too.
 */

import type { RunnerReport } from '@osdlc/system-model/detect'
import type { ExecGate } from '@osdlc/trust-repo'

import { DISCOVERY_VALUES, type ConfigLayer, type Settings } from '../config.ts'
import { execOffSource, type Unknown } from '../core/unknowns.ts'
import { groupRank } from '../groups.ts'
import { terminalSafe } from '../terminal-text.ts'
import type { ToolSummary } from '../tool-info.ts'
import {
  execOffLabel,
  missingBinaryLabel,
  runnerLabel,
  withheldLabel,
  type WithheldReason,
} from '../vocabulary.ts'

/** A withheld runner, as the session's unknowns describe it. */
export type WithheldRunner = Extract<Unknown, { kind: 'withheld' }>

/** A line the cursor can stop on, and what its keys change. */
export type SettingsItem =
  | { kind: 'runner'; runner: string }
  | { kind: 'discovery' }
  | { kind: 'path'; path: string }
  | { kind: 'add-path' }
  | { kind: 'trust' }
  /** A trust scope: a tool trusted on its own, or one a withheld runner needs. */
  | { kind: 'tool'; tool: string; trusted: boolean }

/** One line of the screen. */
export interface SettingsLine {
  text: string
  heading?: boolean | undefined
  /** Present on a line the cursor can stop on. */
  item?: SettingsItem | undefined
}

/** What the screen describes. */
export interface SettingsFacts {
  settings: Settings
  /** The execution decision for this run. */
  gate: Pick<ExecGate, 'allowExec' | 'trusted' | 'reason'>
  /** Whether a trust grant would change this run. */
  trustable: boolean
  /** The grant was removed in this run; execution stays as it was. */
  revoked: boolean
  /** The catalog's reports, in display order. */
  reports: readonly RunnerReport[]
  /** Why withheld runners are withheld, or null when nothing is. */
  withheld: WithheldReason | null
  /** Each withheld runner, with its label and the trust scopes it still needs. */
  withheldRunners: readonly WithheldRunner[]
  /** The registered tools, for a runner's language, description and homepage. */
  tools: readonly ToolSummary[]
  /** The tool ids trusted on their own here. */
  trustedTools: readonly string[]
}

const LAYER_WORDS: Record<ConfigLayer, string> = {
  default: 'default',
  user: 'your user config',
  project: 'this project',
}

/** `this project`, `your user config` or `default`. */
function layerWords(layer: ConfigLayer): string {
  return LAYER_WORDS[layer]
}

function valueOf<T>(settings: Settings, key: string): { value: T; source: ConfigLayer } {
  const found = settings.settings.find((s) => s.key === key)
  return { value: found?.value as T, source: found?.source ?? 'default' }
}

/** The runner ids in display order: collected ones, then disabled ones. */
export function knownRunners(facts: Pick<SettingsFacts, 'settings' | 'reports'>): string[] {
  const disabled = valueOf<string[] | undefined>(facts.settings, 'runners.disabled').value ?? []
  const listed = facts.reports.map((r) => r.runner)
  return [...listed, ...disabled.filter((d) => !listed.includes(d)).sort()]
}

/**
 * What the settings screen says about a runner beyond on or off: its
 * language when it has one, homepage and description, from its tool's
 * summary. A custom tool's text is repository text, so it is filtered.
 */
export function toolNote(tools: readonly ToolSummary[], runner: string): string {
  const tool = tools.find((t) => t.id === runner)
  if (tool === undefined) return ''
  return terminalSafe(
    [tool.ecosystem === null ? null : tool.language, tool.homepage, tool.description]
      .filter((s) => s !== null && s !== '')
      .join('  '),
  )
}

/** Why execution is off, in words, for the screen and the status line. */
export function execOffCause(settings: Settings, gate: Pick<ExecGate, 'reason'>): string {
  if (gate.reason === 'untrusted') return 'this repository is not trusted'
  return execOffLabel(execOffSource(settings))
}

/** The screen's lines. */
export function settingsLines(facts: SettingsFacts): SettingsLine[] {
  const out: SettingsLine[] = []
  const { settings } = facts
  const disabled = new Set(valueOf<string[] | undefined>(settings, 'runners.disabled').value ?? [])
  const disabledSource = valueOf(settings, 'runners.disabled').source
  const order = valueOf<string[] | undefined>(settings, 'runners.order')

  out.push({ text: `RUNNERS  (on or off: ${layerWords(disabledSource)})`, heading: true })
  const runners = knownRunners(facts)
  if (runners.length === 0) out.push({ text: '  no runners found' })
  const pad = Math.max(0, ...runners.map((r) => runnerLabel(r).length))
  for (const runner of runners) {
    const report = facts.reports.find((r) => r.runner === runner)
    const off = disabled.has(runner)
    const held = facts.withheldRunners.find((w) => w.runner === runner)
    const note = off
      ? 'not collected'
      : report?.skippedForExec === true && facts.withheld !== null
        ? (held?.label ?? withheldLabel(facts.withheld))
        : report?.tool !== undefined && !report.tool.found
          ? missingBinaryLabel(report.tool.binary)
          : toolNote(facts.tools, runner)
    out.push({
      text: `${off ? 'off' : 'on '}  ${runnerLabel(runner).padEnd(pad)}  ${note}`.trimEnd(),
      item: { kind: 'runner', runner },
    })
  }
  out.push({
    text: `  order: ${order.value === undefined || order.value.length === 0 ? 'alphabetical' : order.value.join(' ')}  (${layerWords(order.source)})`,
  })
  out.push({ text: '' })

  out.push({ text: 'EXECUTION', heading: true })
  out.push({ text: trustText(facts), item: { kind: 'trust' } })
  out.push({
    text: `  this run: ${facts.gate.allowExec ? 'on' : `off — ${execOffCause(settings, facts.gate)}`}`,
  })
  const allowExec = valueOf<boolean>(settings, 'allowExec')
  out.push({
    text: `  allowExec: ${String(allowExec.value === true)}  (${layerWords(allowExec.source)})`,
  })
  out.push({ text: '  a project file can only turn execution off; trust is what turns it on' })
  out.push({ text: '' })
  out.push(...toolTrustLines(facts))

  const discovery = valueOf<string>(settings, 'discovery')
  out.push({ text: `DISCOVERY  (${layerWords(discovery.source)})`, heading: true })
  out.push({ text: `${String(discovery.value)}`, item: { kind: 'discovery' } })
  out.push({ text: '' })

  const excluded = valueOf<string[] | undefined>(settings, 'excludePaths')
  out.push({ text: `EXCLUDED PATHS  (${layerWords(excluded.source)})`, heading: true })
  for (const path of excluded.value ?? []) out.push({ text: path, item: { kind: 'path', path } })
  out.push({ text: '+ add a path', item: { kind: 'add-path' } })
  out.push({ text: '' })

  out.push({ text: `project file: ${settings.loaded.locations.project}` })
  out.push({ text: `user file: ${settings.loaded.locations.user}` })
  for (const warning of settings.warnings) out.push({ text: `warning: ${warning}` })
  return out
}

/**
 * The TOOL TRUST section: each tool trusted on its own, then each scope a
 * withheld runner still needs. Empty when per-tool trust does not apply.
 */
function toolTrustLines(facts: SettingsFacts): SettingsLine[] {
  const needed = new Map<string, string[]>()
  for (const w of facts.withheldRunners) {
    for (const scope of w.missing ?? []) {
      if (facts.trustedTools.includes(scope)) continue
      needed.set(scope, [...(needed.get(scope) ?? []), w.runner])
    }
  }
  if (facts.trustedTools.length === 0 && needed.size === 0) return []
  const out: SettingsLine[] = [{ text: 'TOOL TRUST  (one tool at a time)', heading: true }]
  const pad = Math.max(...[...facts.trustedTools, ...needed.keys()].map((t) => t.length))
  for (const tool of facts.trustedTools) {
    out.push({
      text: `trusted      ${tool.padEnd(pad)}  (u removes)`,
      item: { kind: 'tool', tool, trusted: true },
    })
  }
  for (const [tool, runners] of needed) {
    const by = runners.map(runnerLabel).join(', ')
    out.push({
      text:
        `not trusted  ${tool.padEnd(pad)}  needed by ${by}` +
        (facts.trustable ? ' (t trusts it)' : ''),
      item: { kind: 'tool', tool, trusted: false },
    })
  }
  out.push({ text: '' })
  return out
}

function trustText(facts: SettingsFacts): string {
  if (facts.revoked) return 'trust: removed; this run keeps its execution setting'
  if (facts.gate.trusted) return 'trust: trusted (u removes the grant)'
  if (facts.trustable) return 'trust: not trusted (t to trust)'
  return 'trust: not trusted'
}

/** A write the screen makes: which key, and the new value. */
export interface SettingsEdit {
  key: string
  value: unknown
}

/** The edit that turns `runner` on or off. */
export function toggleRunner(settings: Settings, runner: string): SettingsEdit {
  const disabled = valueOf<string[] | undefined>(settings, 'runners.disabled').value ?? []
  const value = disabled.includes(runner)
    ? disabled.filter((d) => d !== runner)
    : [...disabled, runner]
  return { key: 'runners.disabled', value }
}

/**
 * The edit that moves `runner` past the runner before or after it on screen.
 * Null when the list would not change: at the end of its group, since groups
 * keep their order, and for a runner that is turned off.
 *
 * The configured order can name runners that are not on screen, which this
 * repository lacks or a flag hides. They keep their place.
 */
export function moveRunner(
  facts: Pick<SettingsFacts, 'settings' | 'reports'>,
  runner: string,
  step: -1 | 1,
): SettingsEdit | null {
  const shown = facts.reports.map((r) => r.runner)
  const at = shown.indexOf(runner)
  const neighbor = at === -1 ? undefined : shown[at + step]
  if (neighbor === undefined || groupRank(neighbor) !== groupRank(runner)) return null
  const configured = valueOf<string[] | undefined>(facts.settings, 'runners.order').value ?? []
  // A runner the order does not name comes after those it names, as on screen.
  const order = [...new Set([...configured, ...shown])].filter((r) => r !== runner)
  order.splice(order.indexOf(neighbor) + (step === 1 ? 1 : 0), 0, runner)
  return { key: 'runners.order', value: order }
}

/** The edit that moves discovery to its next value. */
export function cycleDiscovery(settings: Settings): SettingsEdit {
  const now = valueOf<string>(settings, 'discovery').value
  const at = DISCOVERY_VALUES.indexOf(now as (typeof DISCOVERY_VALUES)[number])
  return {
    key: 'discovery',
    value: DISCOVERY_VALUES[(at + 1) % DISCOVERY_VALUES.length],
  }
}

/** The edit that adds or removes an excluded path. Null when nothing would change. */
export function editPaths(
  settings: Settings,
  change: { add: string } | { remove: string },
): SettingsEdit | null {
  const now = valueOf<string[] | undefined>(settings, 'excludePaths').value ?? []
  let value: string[]
  if ('add' in change) {
    const path = change.add.trim()
    if (path === '' || now.includes(path)) return null
    value = [...now, path]
  } else {
    if (!now.includes(change.remove)) return null
    value = now.filter((p) => p !== change.remove)
  }
  return { key: 'excludePaths', value }
}
