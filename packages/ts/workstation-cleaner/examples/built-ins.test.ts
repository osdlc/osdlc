/**
 * The shipped plugins, built from the package as a program builds them: each
 * factory and definition makes the plugin its name constant names, `inspect`
 * lists them all in a throwaway home, the `node` plugin keeps the contract
 * on a real checkout, and the README's `cursor` example runs.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterAll, expect, test, vi } from 'vitest'

import {
  AGENT_HISTORY_PLUGIN,
  BUILT_IN_PLUGINS,
  CARGO_PLUGIN,
  DOCKER_PLUGIN,
  JETBRAINS_PLUGIN,
  NODE_PLUGIN,
  OLLAMA_PLUGIN,
  ORCA_PLUGIN,
  TOOLCHAINS_PLUGIN,
  VSCODE_PLUGIN,
  agentHistoryDefinition,
  cargoPlugin,
  dockerPlugin,
  gitDefinitionWith,
  gitPlugin,
  inspect,
  jetbrainsPlugin,
  nodePlugin,
  ollamaPlugin,
  orcaPlugin,
  plan,
  toolchainsDefinition,
  toolchainsPlugin,
  vscodePlugin,
  vscodeUserDir,
  type Plugin,
  type PluginDefinition,
} from '@osdlc/workstation-cleaner'
import { CURSOR_PLUGIN, cursorPlugin, cursorUserDir, survey } from '@osdlc/workstation-cleaner'
import { pluginKit } from '@osdlc/workstation-cleaner/plugin'
import { ageTree, contractSuite, tempHome } from '@osdlc/workstation-cleaner/testing'

const home = tempHome()
afterAll(() => home.cleanup())

/** `def` as the command line makes it: its settings' defaults, on a kit of its own. */
const made = (def: PluginDefinition): Plugin =>
  def.create({
    settings: def.settings.parse({}),
    env: home.env,
    kit: pluginKit(def.name, { env: home.env }),
  })

test('each factory and definition makes the plugin its constant names', () => {
  const kit = pluginKit('example', { env: home.env })
  const plugins: Array<[Plugin, string]> = [
    [gitPlugin(), 'git'],
    [made(gitDefinitionWith({ sweep: { only: ['worktree'] } })), 'git'],
    [cargoPlugin(), CARGO_PLUGIN],
    [nodePlugin(), NODE_PLUGIN],
    [vscodePlugin({ env: home.env }), VSCODE_PLUGIN],
    [cursorPlugin({ env: home.env }), CURSOR_PLUGIN],
    [orcaPlugin({ env: home.env }), ORCA_PLUGIN],
    [dockerPlugin({ env: home.env }), DOCKER_PLUGIN],
    [ollamaPlugin({ env: home.env }), OLLAMA_PLUGIN],
    [made(agentHistoryDefinition), AGENT_HISTORY_PLUGIN],
    [jetbrainsPlugin({ env: home.env }, kit), JETBRAINS_PLUGIN],
    [toolchainsPlugin(kit, home.env), TOOLCHAINS_PLUGIN],
    [made(toolchainsDefinition), TOOLCHAINS_PLUGIN],
  ]
  for (const [plugin, name] of plugins) expect(plugin.name).toBe(name)
  expect(vscodeUserDir({ HOME: '/home/me' }, 'linux')).toBe('/home/me/.config/Code/User')
})

test('inspect lists every shipped plugin, and runs none that reads outside a throwaway home', async () => {
  const plugins = BUILT_IN_PLUGINS.map(made)
  const seen = await inspect(plugins, {
    cwd: home.home,
    targets: [home.home],
    allow: [],
    home: home.home,
    // Not the account's home: the plugins that read state outside it stay out.
    accountHome: null,
  })
  expect(seen.plugins.map((p) => p.name)).toEqual(BUILT_IN_PLUGINS.map((d) => d.name))
  const guarded = BUILT_IN_PLUGINS.filter((d) => d.readsOutsideHome).map((d) => d.name)
  expect(guarded).toEqual(['orca', 'docker', 'ollama', 'toolchains'])
  for (const p of seen.plugins.filter((p) => guarded.includes(p.name)))
    expect(p.detected).toBe(false)
})

test('the node plugin keeps the contract on an idle linked worktree', async () => {
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
  }
  const root = join(home.home, 'repo')
  const wt = join(home.home, 'wt')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'initial')
  git(root, 'worktree', 'add', '-q', wt, '-b', 'linked')
  writeFileSync(join(root, 'package.json'), '{}')
  writeFileSync(join(wt, 'package.json'), '{}')
  mkdirSync(join(wt, 'node_modules', 'a'), { recursive: true })
  writeFileSync(join(wt, 'node_modules', 'a', 'index.js'), '')
  ageTree(wt, 72)
  const plugin = nodePlugin()

  expect(await contractSuite(plugin, { cwd: root, targets: [root] })).toEqual([])

  const found = plan(await survey([plugin], { cwd: root, targets: [root], allow: [] }))
  expect(found.candidates.map((c) => c.path)).toEqual([join(wt, 'node_modules')])
})

// The plugin knows Cursor's folder on macOS and Linux only.
const known = process.platform === 'darwin' || process.platform === 'linux'
test.skipIf(!known)(
  "the README's cursor example finds the storage of a folder that is gone",
  async () => {
    // A home of its own, so this machine's Cursor is not read.
    const made = tempHome()
    vi.stubEnv('HOME', made.home)
    vi.stubEnv('XDG_CONFIG_HOME', undefined)
    vi.stubEnv('VSCODE_APPDATA', undefined)
    try {
      const storage = join(cursorUserDir(process.env, process.platform)!, 'workspaceStorage')
      const gone = join(storage, 'gone')
      mkdirSync(gone, { recursive: true })
      const folder = pathToFileURL(join(made.home, 'deleted-project')).href
      writeFileSync(join(gone, 'workspace.json'), JSON.stringify({ folder }))
      ageTree(gone, 72)

      // Cursor's `User` folder here: undefined on a platform the plugin does not know.
      const userDir = cursorUserDir(process.env, process.platform)
      // prettier-ignore
      const s = await survey([cursorPlugin({ userDir })], { cwd: process.cwd(), targets: [], allow: [] })
      const ofCursor = s.candidates.filter((c) => c.owner === CURSOR_PLUGIN)

      expect(ofCursor.map((c) => c.path)).toEqual([gone])
    } finally {
      vi.unstubAllEnvs()
      made.cleanup()
    }
  },
)
