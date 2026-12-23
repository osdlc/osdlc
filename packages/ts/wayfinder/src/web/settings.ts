/**
 * The settings screen: this project's configuration, and edits to it.
 *
 * It reads `way config list` and `way trust --show`, and Save writes each
 * edit with `way config set`, so the screen and the command line read and
 * write the same files with the same rules. Edits are staged; nothing is
 * written until Save. The project config is a committed file, so a click
 * must not silently change someone's working tree.
 *
 * Trust of the repository, or of one tool, is granted here only after the
 * person confirms (see `trustRepo`, `trustTool`). Settings the page may not
 * write (`allowExec`, the trust policy, `tools`) are shown read-only, with
 * the commands that change them.
 *
 * It is not the runner picker. The picker in the header filters this visit
 * and is then forgotten. This screen sets which runners the project uses.
 *
 * Its state lives here, not in `state.ts`. The staged edits belong to the
 * dialog and mean nothing once it closes.
 */

import {
  CLI_ONLY_KEYS,
  OPEN_VALUES,
  THEME_VALUES,
  settingLayer,
  type Theme,
} from '../config-keys.ts'
import { APP, BIN, WITHHELD, listWords, runnerLabel } from '../vocabulary.ts'
import {
  failureText,
  load,
  readConfig,
  setSetting,
  settingSource,
  settingValue,
  trustRepo,
  trustTool,
  unsetSetting,
  takeRunnerOrder,
  untrustRepo,
  untrustTool,
  type ConfigView,
} from './api.ts'
import { state, toolInfo } from './state.ts'
import { escapeHtml, homepageLink, setThemeButton, shown, withheldNote } from './view.ts'

/** What the server last said the configuration is. */
let loaded: ConfigView | null = null

/** Runner ids the catalog reported. The config alone cannot supply them. */
let knownRunners: readonly string[] = []

/**
 * Edits not yet written, by dotted key. Empty means nothing is unsaved. This
 * is the only unsaved-changes test, since a separate boolean could disagree.
 */
let staged: Record<string, unknown> = {}

/** The key a Save is writing now, or null. */
let writing: string | null = null

/** What the last Save, grant or reset came to, shown until the next one, Revert or a reopen. */
let notice: { kind: 'err' | 'ok'; text: string } | null = null

/** The file `key` is written to: the rule the terminal UI's session uses. */
function layerOf(key: string): 'user' | 'project' {
  return settingLayer(key, settingSource(loaded, key))
}

// ------------------------------------------------------------------ values

/** The value a key would have if Save were pressed now. */
function valueOf(key: string): unknown {
  if (key in staged) return staged[key]
  return settingValue(loaded, key)
}

function stringsAt(key: string): string[] {
  const value = valueOf(key)
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** Whether two values of `key` mean the same. The order of `runners.disabled` means nothing. */
function sameValue(key: string, a: unknown, b: unknown): boolean {
  const text = (value: unknown): string =>
    JSON.stringify(
      key === 'runners.disabled' && Array.isArray(value) ? [...new Set(value)].sort() : value,
    )
  return text(a) === text(b)
}

/**
 * Stage a value, or drop the edit when it matches the value in use now.
 * Toggling a checkbox and toggling it back leaves the screen clean. While a
 * Save writes the key, the value in use is about to change, so an edit that
 * undoes it is kept.
 */
function stage(key: string, value: unknown): void {
  if (key !== writing && sameValue(key, settingValue(loaded, key), value)) delete staged[key]
  else staged[key] = value
}

function isDirty(): boolean {
  return Object.keys(staged).length > 0
}

/** The path of a layer's file. */
function fileOf(layer: string): string {
  return loaded?.locations.find((l) => l.layer === layer)?.path ?? layer
}

// ------------------------------------------------------------------ render

/** Where a value came from, said the way `way config list` says it. */
function layerNote(key: string): string {
  if (key in staged) {
    return '<span class="set-layer" data-layer="staged">unsaved</span>'
  }
  const layer = settingSource(loaded, key)
  const where =
    layer === 'project' ? 'this project' : layer === 'user' ? 'your user config' : 'the default'
  return (
    '<span class="set-layer" data-layer="' +
    escapeHtml(layer) +
    '">' +
    escapeHtml(where) +
    '</span>'
  )
}

function section(title: string, key: string | null, body: string): string {
  return (
    '<section class="set-section">' +
    '<h3>' +
    escapeHtml(title) +
    (key === null ? '' : layerNote(key)) +
    '</h3>' +
    body +
    '</section>'
  )
}

/** A command a person can paste, as one line. */
function command(text: string): string {
  return '<code class="set-cmd">' + escapeHtml(text) + '</code>'
}

/** The runners withheld in the current catalog, by id. */
function withheldRunners(): Set<string> {
  return new Set(state.unknowns.filter((u) => u.kind === 'withheld').map((u) => u.runner))
}

function runnersSection(): string {
  const disabled = new Set(stringsAt('runners.disabled'))
  const withheld = withheldRunners()
  // Every runner the catalog knows, plus any named in `disabled`. A disabled
  // runner is not collected, so listing only collected runners would hide
  // the rows this section exists to show.
  const names = [...new Set([...knownRunners, ...disabled])].sort((a, b) =>
    runnerLabel(a).localeCompare(runnerLabel(b)),
  )
  const rows = names
    .map((name) => {
      const on = !disabled.has(name)
      // On or off is the setting. Withheld is a separate fact: an enabled
      // runner that was not read this time.
      const note = on && withheld.has(name) ? ', ' + withheldNote(name) : ''
      // What the tool is, from `way providers`. Text, so it is escaped, as
      // all text is.
      const tool = toolInfo(name)
      const about =
        tool === undefined
          ? ''
          : (tool.description !== null
              ? '<span class="set-desc">' + shown(tool.description, true) + '</span>'
              : '') +
            '<span class="set-tool">' +
            escapeHtml(tool.language) +
            (homepageLink(tool.homepage) !== ''
              ? ' · ' + homepageLink(tool.homepage, 'homepage')
              : '') +
            '</span>'
      return (
        '<tr><td><input type="checkbox" data-set-runner="' +
        escapeHtml(name) +
        '"' +
        (on ? ' checked' : '') +
        ' aria-label="Collect ' +
        shown(runnerLabel(name)) +
        '" /></td>' +
        '<td><code>' +
        shown(runnerLabel(name)) +
        '</code>' +
        about +
        '</td>' +
        '<td class="set-state">' +
        escapeHtml((on ? 'on' : 'off') + note) +
        '</td></tr>'
      )
    })
    .join('')
  const order = stringsAt('runners.order')
  const orderSource = settingSource(loaded, 'runners.order')
  return section(
    'Runners',
    'runners.disabled',
    (names.length === 0
      ? '<p class="set-empty">no runners detected</p>'
      : '<table class="set-table"><tbody>' + rows + '</tbody></table>') +
      '<p class="set-sub">Order: ' +
      (order.length === 0
        ? 'alphabetical'
        : order.map((r) => '<code>' + shown(runnerLabel(r)) + '</code>').join(' ')) +
      ' ' +
      layerNote('runners.order') +
      // The way back is offered only for an order in the user's own config.
      // The project's order is a committed choice, edited in its file.
      (orderSource === 'user'
        ? '<button data-reset-order="1">Reset to the default order</button>'
        : '') +
      '</p>' +
      '<p class="set-sub">Drag a tab or a Runners row to reorder; the order is saved in ' +
      (orderSource === 'project' ? 'the project file' : 'your user config') +
      '.</p>',
  )
}

function executionSection(): string {
  const config = loaded!
  // What this page's reads do is decided per call, from the trust store and
  // the flags `serve` started with. The catalog says whether it ran with
  // execution.
  const running = state.catalog?.allowExec === true
  const trust = config.trusted
    ? 'This repository is trusted' +
      (config.trustedBy !== null && config.trustedBy !== 'marker'
        ? ' by your trust policy (' + config.trustedBy + ')'
        : '') +
      ', so runners may run to be read.'
    : running
      ? 'This repository is not trusted, but execution is on: ' +
        BIN +
        ' serve was started with --exec.'
      : state.trustable
        ? 'This repository is not trusted, so runners that must run to be read are ' +
          WITHHELD +
          '.'
        : 'Execution is off for this session, and trusting the repository would not change that.'

  // Untrust removes a marker; a policy-trusted root has none to remove.
  const action =
    config.trusted && config.trustedBy === 'marker'
      ? '<button data-untrust-repo="1">Untrust</button>'
      : !config.trusted && state.trustable
        ? '<button data-trust-repo-settings="1">Trust this repository</button>'
        : ''
  const allowExec = settingValue(loaded, 'allowExec') === true
  return section(
    'Execution',
    'allowExec',
    '<p>' +
      escapeHtml(trust) +
      '</p>' +
      (action === '' ? '' : '<div class="set-actions set-inline">' + action + '</div>') +
      toolTrust() +
      '<p class="set-sub"><code>allowExec</code>: <code>' +
      String(allowExec) +
      '</code>. It is changed from the command line only: ' +
      command(`${BIN} config set allowExec ${String(!allowExec)} --user`) +
      '</p>' +
      '<p class="set-sub">A project file can only turn execution <em>off</em>. ' +
      'Turning it on is the trust grant — a repository cannot grant itself ' +
      'permission to run its own code.</p>',
  )
}

/**
 * Trust one tool at a time: the tools trusted on their own, each with
 * Untrust, and the withheld runners with the tools they still need, each
 * with a grant. Empty when neither applies.
 */
function toolTrust(): string {
  const trusted = state.catalog?.trustedTools ?? []
  const waiting = state.unknowns.flatMap((u) =>
    u.kind === 'withheld' && u.missing !== undefined && u.missing.length > 0 ? [u] : [],
  )
  if (trusted.length === 0 && waiting.length === 0) return ''
  const trustedRows = trusted
    .map(
      (tool) =>
        '<li><code>' +
        escapeHtml(tool) +
        '</code> trusted on its own ' +
        '<button data-untrust-tool="' +
        escapeHtml(tool) +
        '" aria-label="' +
        escapeHtml('Untrust ' + tool) +
        '">Untrust</button></li>',
    )
    .join('')
  // One button per tool, however many runners need it.
  const offered = new Set<string>()
  const waitingRows = waiting
    .map((u) => {
      const grants = (u.missing ?? [])
        .filter((tool) => {
          if (!state.trustable || offered.has(tool)) return false
          offered.add(tool)
          return true
        })
        .map(
          (tool) =>
            '<button data-trust-tool="' +
            escapeHtml(tool) +
            '">' +
            escapeHtml('Trust ' + tool) +
            '</button>',
        )
        .join('')
      return (
        '<li><code>' +
        shown(runnerLabel(u.runner)) +
        '</code> ' +
        escapeHtml(u.label) +
        ' ' +
        grants +
        '</li>'
      )
    })
    .join('')
  return (
    '<h4>Tools</h4>' +
    '<ul class="set-list set-tools">' +
    trustedRows +
    waitingRows +
    '</ul>' +
    '<p class="set-sub">Trusting one tool lets the runners that run it be read, and nothing else. ' +
    command(`${BIN} trust --scope <tool>`) +
    ' does the same; ' +
    command(`${BIN} trust --untrust --scope <tool>`) +
    ' removes it.</p>'
  )
}

const DISCOVERY_MODES = ['auto', 'git', 'walk'] as const

function radios(key: string, values: readonly string[]): string {
  const current = valueOf(key)
  return (
    '<div class="set-radios">' +
    values
      .map(
        (v) =>
          '<label><input type="radio" name="set-' +
          escapeHtml(key) +
          '" data-set-key="' +
          escapeHtml(key) +
          '" data-set-value="' +
          escapeHtml(v) +
          '"' +
          (current === v ? ' checked' : '') +
          ' /> <code>' +
          escapeHtml(v) +
          '</code></label>',
      )
      .join('') +
    '</div>'
  )
}

function discoverySection(): string {
  return section(
    'Discovery',
    'discovery',
    radios('discovery', DISCOVERY_MODES) +
      '<p class="set-sub"><code>auto</code> uses git when the root is a repository and walks it ' +
      'otherwise.</p>',
  )
}

function excludedSection(): string {
  const paths = stringsAt('excludePaths')
  return section(
    'Excluded paths',
    'excludePaths',
    (paths.length === 0
      ? '<p class="set-empty">none</p>'
      : '<ul class="set-list">' +
        paths
          .map(
            (p, i) =>
              '<li><code>' +
              shown(p) +
              '</code>' +
              '<button class="set-x" data-drop-path="' +
              i +
              '" aria-label="Remove ' +
              shown(p) +
              '">×</button></li>',
          )
          .join('') +
        '</ul>') +
      '<div class="set-add"><input type="text" id="set-path" placeholder="vendor, or src/fixtures" ' +
      'aria-label="Path to exclude" /><button data-add-path="1">Add</button></div>' +
      '<p class="set-sub">A bare name matches any path segment; a value with a slash matches ' +
      'from the root. This narrows where runners look, and is not the same as turning a runner off.</p>',
  )
}

function personalSection(): string {
  return section(
    'Personal',
    null,
    '<p class="set-sub">Saved in your user config, not the project.</p>' +
      '<h4>Theme ' +
      layerNote('theme') +
      '</h4>' +
      radios('theme', THEME_VALUES) +
      '<h4>What <code>' +
      escapeHtml(BIN) +
      '</code> opens ' +
      layerNote('open') +
      '</h4>' +
      radios('open', OPEN_VALUES),
  )
}

/** The settings the page may not write, with examples of the commands that do. */
function cliOnlySection(): string {
  const listed = (loaded?.settings ?? []).filter(
    (s) =>
      s.key !== 'allowExec' && CLI_ONLY_KEYS.some((k) => s.key === k || s.key.startsWith(k + '.')),
  )
  const rows = listed
    .map(
      (s) =>
        '<tr><td><code>' +
        escapeHtml(s.key) +
        '</code></td><td><code>' +
        shown(JSON.stringify(s.value) ?? 'unset') +
        '</code> ' +
        layerNote(s.key) +
        '</td></tr>',
    )
    .join('')
  return section(
    'Command line only',
    null,
    '<p class="set-sub">A page must not change the trust policy or name code to load, so these ' +
      'are changed from the command line, for example ' +
      command(`${BIN} config set trust.paths '["~/work"]' --user`) +
      ' or ' +
      command(`${BIN} trust`) +
      '.</p>' +
      (rows === '' ? '' : '<table class="set-table set-ro"><tbody>' + rows + '</tbody></table>'),
  )
}

/** The whole screen, from whatever the module currently holds. */
function screen(): string {
  const config = loaded
  if (config === null) {
    return (
      '<p class="set-empty">Could not read the configuration. The server may have handed ' +
      'over the terminal; start ' +
      escapeHtml(APP) +
      ' again.</p>'
    )
  }
  const dirty = isDirty()
  const message =
    notice === null
      ? ''
      : '<p class="set-notice" role="status" data-kind="' +
        escapeHtml(notice.kind) +
        '">' +
        shown(notice.text, true) +
        '</p>'
  const files = [...new Set(Object.keys(staged).map((k) => layerOf(k)))]
  return (
    '<div class="set-head"><h2 id="settings-title">Settings' +
    (dirty ? ' <span class="set-dirty">' + Object.keys(staged).length + ' unsaved</span>' : '') +
    '</h2>' +
    '<p class="set-file">Project: ' +
    shown(fileOf('project')) +
    '</p><p class="set-file">User: ' +
    shown(fileOf('user')) +
    '</p></div>' +
    message +
    runnersSection() +
    executionSection() +
    discoverySection() +
    excludedSection() +
    personalSection() +
    cliOnlySection() +
    '<div class="set-actions">' +
    '<button data-settings-revert="1"' +
    (dirty ? '' : ' disabled') +
    '>Revert</button>' +
    '<button data-settings-save="1"' +
    (dirty ? '' : ' disabled') +
    '>' +
    escapeHtml(
      dirty
        ? 'Save to ' +
            files.map((l) => (l === 'user' ? 'your user config' : 'the project file')).join(' and ')
        : 'Save',
    ) +
    '</button>' +
    '</div>'
  )
}

// ------------------------------------------------------------------ wiring

/** The path typed but not added yet. */
function pathField(): HTMLInputElement | null {
  return document.getElementById('set-path') as HTMLInputElement | null
}

/**
 * Repaint the dialog body in place. The markup is replaced in full, so the
 * control that had focus is found again by its id and data attributes, and a
 * path typed but not added yet is put back.
 */
function repaint(): void {
  const body = document.getElementById('settings-body')
  if (body === null) return
  const typed = pathField()?.value ?? ''
  const active = document.activeElement as HTMLElement | null
  const had = active !== null && active !== body && body.contains(active) ? active : null
  body.innerHTML = screen()
  const field = pathField()
  if (field !== null) field.value = typed
  if (had === null) return
  const name = (el: HTMLElement): string => el.id + JSON.stringify(el.dataset)
  const same = [...body.querySelectorAll<HTMLElement>(had.localName)].find(
    (el) => name(el) === name(had),
  )
  // The control may be gone (the last path was removed) or disabled (Save).
  // The body then keeps focus, so the keyboard stays in the dialog.
  const to = same === undefined || (same as HTMLButtonElement).disabled ? body : same
  to.focus({ preventScroll: true })
}

/**
 * Seed the screen from a fresh read and return its markup.
 *
 * Staged edits are dropped: keeping them across a close would let a later Save
 * write something the person had walked away from.
 */
export function openSettings(config: ConfigView | null, known: readonly string[]): string {
  loaded = config
  knownRunners = known
  staged = {}
  notice = null
  return screen()
}

/**
 * Handle a click inside the settings dialog. Returns true when this function
 * handled it, so the page's shared click listener can stop.
 */
export function handleSettingsClick(target: HTMLElement): boolean {
  const runner = target.closest('[data-set-runner]') as HTMLInputElement | null
  if (runner !== null) {
    const name = runner.dataset['setRunner']!
    const disabled = new Set(stringsAt('runners.disabled'))
    // The checkbox means "collect this", so checking it removes the name from
    // the disabled list.
    if (runner.checked) disabled.delete(name)
    else disabled.add(name)
    stage('runners.disabled', [...disabled].sort())
    repaint()
    return true
  }

  const radio = target.closest('[data-set-key]') as HTMLElement | null
  if (radio !== null) {
    stage(radio.dataset['setKey']!, radio.dataset['setValue']!)
    repaint()
    return true
  }

  const drop = target.closest('[data-drop-path]') as HTMLElement | null
  if (drop !== null) {
    const paths = stringsAt('excludePaths')
    paths.splice(Number(drop.dataset['dropPath']), 1)
    stage('excludePaths', paths)
    repaint()
    return true
  }

  if (target.closest('[data-add-path]') !== null) {
    const field = pathField()
    const value = field?.value.trim() ?? ''
    if (value !== '') {
      stage('excludePaths', [...stringsAt('excludePaths'), value])
      field!.value = ''
      repaint()
    }
    return true
  }

  if (target.closest('[data-trust-repo-settings]') !== null) {
    // `trustRepo` asks the person before the grant is sent.
    void trustRepo().then((result) => {
      notice = result.ok
        ? { kind: 'ok', text: 'Trusted. Runners that must run to be read are read now.' }
        : result.declined
          ? null
          : { kind: 'err', text: 'trust failed: ' + result.detail }
      void reload()
    })
    return true
  }

  const grant = target.closest('[data-trust-tool]') as HTMLElement | null
  if (grant !== null) {
    const tool = grant.dataset['trustTool']!
    // `trustTool` asks the person before the grant is sent.
    void trustTool(tool).then((result) => {
      notice = result.ok
        ? { kind: 'ok', text: 'Trusted ' + tool + '. The runners that run it are read now.' }
        : result.declined
          ? null
          : { kind: 'err', text: 'trust ' + tool + ' failed: ' + result.detail }
      void reload()
    })
    return true
  }

  const revoke = target.closest('[data-untrust-tool]') as HTMLElement | null
  if (revoke !== null) {
    const tool = revoke.dataset['untrustTool']!
    void untrustTool(tool).then((result) => {
      notice = result.ok
        ? {
            kind: 'ok',
            text: 'Untrusted ' + tool + '. The runners that run it are withheld again.',
          }
        : { kind: 'err', text: 'untrust ' + tool + ' failed: ' + (result.detail ?? '') }
      void reload()
    })
    return true
  }

  if (target.closest('[data-untrust-repo]') !== null) {
    void untrustRepo().then((result) => {
      notice = result.ok
        ? { kind: 'ok', text: 'Untrusted. Runners that must run to be read are withheld again.' }
        : { kind: 'err', text: result.detail ?? 'untrust failed' }
      void reload()
    })
    return true
  }

  if (target.closest('[data-reset-order]') !== null) {
    void unsetSetting('runners.order', 'user').then(async (result) => {
      notice = result.ok
        ? { kind: 'ok', text: 'Removed runners.order from ' + result.doc.file + '.' }
        : { kind: 'err', text: failureText(result) }
      // The runners no order names keep the catalog's, which the old order set.
      if (result.ok) await load()
      // Reads the order in use now, which is still the old one after a failure.
      await reload()
    })
    return true
  }

  if (target.closest('[data-settings-revert]') !== null) {
    staged = {}
    notice = null
    repaint()
    return true
  }

  if (target.closest('[data-settings-save]') !== null) {
    void commit()
    return true
  }

  return false
}

/**
 * Re-read the configuration and repaint, keeping any staged edits and the
 * current notice.
 */
async function reload(): Promise<void> {
  await refresh()
  repaint()
}

/** Read the configuration again. A failed read keeps the last one. */
async function refresh(): Promise<void> {
  const fresh = await readConfig()
  if (fresh === null) return
  loaded = fresh
  takeRunnerOrder(fresh)
}

/** Put a value just written into {@link loaded}, so an edit made before the next read compares with it. */
function noteWritten(key: string, value: unknown, layer: string): void {
  if (loaded === null) return
  const others = loaded.settings.filter((s) => s.key !== key)
  loaded = { ...loaded, settings: [...others, { key, value, source: layer }] }
}

/**
 * Write the staged edits, one `config set` each, and say what was written
 * where. A refused write stops there and keeps it and the edits after it
 * staged, so nothing the person typed is lost.
 */
export async function commit(): Promise<void> {
  const written = new Map<string, string[]>()
  let failure: string | null = null
  for (const [key, value] of Object.entries(staged)) {
    const layer = layerOf(key)
    writing = key
    const result = await setSetting(key, value, layer)
    writing = null
    if (result.ok) noteWritten(key, value, layer)
    // An edit made to the same key while the write ran stays staged, unless it
    // is the value in use now.
    if (key in staged && sameValue(key, staged[key], settingValue(loaded, key))) delete staged[key]
    if (!result.ok) {
      failure = key + ': ' + failureText(result)
      break
    }
    written.set(result.doc.file, [...(written.get(result.doc.file) ?? []), key])
    if (key === 'theme') applyTheme(value as Theme)
  }
  const saved = [...written].map(([file, keys]) => 'Saved ' + listWords(keys) + ' to ' + file + '.')
  notice =
    failure === null
      ? { kind: 'ok', text: saved.join(' ') || 'Nothing to save.' }
      : { kind: 'err', text: [...saved, 'Not saved: ' + failure].join(' ') }
  await refresh()
  repaint()
  // The notice is at the top. Not after the read below, which can take
  // seconds: by then the person can be typing further down.
  const body = document.getElementById('settings-body')
  if (body !== null) body.scrollTop = 0
  // A saved runner, discovery or path setting changes what the next read collects.
  if (written.size > 0) {
    state.fingerprint = ''
    await load()
  }
}

/** Show `theme` now, as the server will on the next load. */
function applyTheme(theme: Theme): void {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.setAttribute('data-theme', theme)
  setThemeButton(theme)
}
