// Builds a demo home folder to try workstation-cleaner on, without the real one:
//
//   node scripts/demo-home.mjs <empty folder>
//
// It makes, under <folder>:
//   dev/app            a git repository with a local "remote" in remotes/app.git and
//                      two linked worktrees: wt-merged (its work landed on main) and
//                      wt-wip (a commit that never landed), each with an idle node_modules
//   dev/engine         a Rust repository with a linked worktree whose target/ is 30 days
//                      old, and a main checkout whose target/ was built 2 hours ago
//   dev/keep           a repository the config's ignore list names
//   vscode/Code/...    VS Code state for two folders that are gone, one of them holding
//                      a chat (so deleting it loses that history)
//   .config/workstation-cleaner/config.json   the three repositories as targets,
//                      ~/dev/keep ignored, plugins that read outside home off
//   demo-run.sh        runs a command with this folder as HOME and every XDG folder,
//                      and nothing else of the caller's environment
//
// Run the tool against it only through demo-run.sh.
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { Git } from '@osdlc/typed-git'

const HOUR = 3600 * 1000

const [target] = process.argv.slice(2)
if (target === undefined) {
  process.stderr.write('usage: node scripts/demo-home.mjs <empty folder>\n')
  process.exit(2)
}
mkdirSync(target, { recursive: true })
const home = realpathSync(resolve(target))
if (home === realpathSync(homedir()) || home === '/') {
  process.stderr.write(`demo-home: refusing ${home}: that is a real home folder\n`)
  process.exit(2)
}
if (readdirSync(home).length > 0) {
  process.stderr.write(`demo-home: ${home} is not empty; give an empty or new folder\n`)
  process.exit(2)
}

// git gets only these variables: every other one the caller has is unset.
const gitEnv = {
  ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])),
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Demo',
  GIT_AUTHOR_EMAIL: 'demo@example.invalid',
  GIT_COMMITTER_NAME: 'Demo',
  GIT_COMMITTER_EMAIL: 'demo@example.invalid',
}
/** A typed-git client in `cwd`, with that environment. */
const git = (cwd) => new Git(cwd, { env: gitEnv, config: [['init.defaultBranch', 'main']] })

/** `git branch <name> <start>`: the branch made at `start`, its reflog saying so. */
const branch = (dir, name, start) =>
  git(dir).updateRef(`refs/heads/${name}`, git(dir).resolveRef(start), {
    oldSha: null,
    reason: `branch: Created from ${start}`,
  })

const write = (path, text) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** A file of `kb` kilobytes, so sizes show. */
const blob = (path, kb) => write(path, 'x'.repeat(kb * 1024))

/** Set every file and folder under `dir`, and `dir`, to `hoursAgo` hours ago. */
function age(dir, hoursAgo) {
  const t = new Date(Date.now() - hoursAgo * HOUR)
  const walk = (p) => {
    const s = statSync(p, { throwIfNoEntry: false })
    if (s === undefined) return
    if (s.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e))
    utimesSync(p, t, t)
  }
  walk(dir)
}

/** A fake node_modules of a few packages. */
function nodeModules(dir, kb) {
  for (const pkg of ['left-pad', 'react', 'typescript']) {
    write(join(dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg }))
    blob(join(dir, 'node_modules', pkg, 'index.js'), kb)
  }
}

/** A repository at `dev/<name>` with a bare remote at `remotes/<name>.git` and one pushed commit. */
function repo(name, files) {
  const bare = join(home, 'remotes', `${name}.git`)
  const dir = join(home, 'dev', name)
  mkdirSync(bare, { recursive: true })
  git(bare).init(bare, { quiet: true, bare: true })
  mkdirSync(dir, { recursive: true })
  git(dir).init(dir, { quiet: true })
  for (const [rel, text] of Object.entries(files)) write(join(dir, rel), text)
  git(dir).add([], { all: true })
  git(dir).commit({ message: 'initial' })
  git(dir).remoteAdd('origin', bare)
  git(dir).push('origin', 'main')
  // What `push -u` writes: main tracks origin/main.
  git(dir).configSet('branch.main.remote', 'origin')
  git(dir).configSet('branch.main.merge', 'refs/heads/main')
  return dir
}

// dev/app: a merged worktree and one with work that never landed, each with node_modules.
const app = repo('app', {
  'package.json': JSON.stringify({ name: 'app', version: '1.0.0' }, null, 2),
  '.gitignore': 'node_modules\n',
  'README.md': '# app\n',
})
const merged = join(home, 'dev', 'app-worktrees', 'wt-merged')
git(app).worktreeAdd(merged, { branch: 'feature/merged', startPoint: 'main' })
write(join(merged, 'src', 'feature.js'), 'export const feature = 1\n')
git(merged).add([], { all: true })
git(merged).commit({ message: 'add the feature' })
git(app).merge('feature/merged', { noFf: true, message: 'Merge feature/merged' })
git(app).push('origin', 'main')
nodeModules(merged, 900)

const wip = join(home, 'dev', 'app-worktrees', 'wt-wip')
git(app).worktreeAdd(wip, { branch: 'experiment/wip', startPoint: 'main' })
write(join(wip, 'src', 'experiment.js'), 'export const tryIt = true\n')
git(wip).add([], { all: true })
git(wip).commit({ message: 'an experiment that never landed' })
nodeModules(wip, 1500)
// A branch with no worktree whose work landed, and one whose work did not.
branch(app, 'old-merged', 'main')
branch(app, 'stale-idea', 'experiment/wip')
age(merged, 24 * 9)
age(wip, 24 * 3)

// dev/engine: a Rust repository; the linked worktree's target/ is a month old.
const engine = repo('engine', {
  'Cargo.toml': '[package]\nname = "engine"\nversion = "0.1.0"\nedition = "2021"\n',
  'src/main.rs': 'fn main() {}\n',
  '.gitignore': 'target\n',
})
function cargoTarget(checkout, hoursAgo, kb) {
  const t = join(checkout, 'target')
  write(join(t, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n')
  write(join(t, 'debug', '.fingerprint', 'engine-1a2b', 'bin-engine'), 'fingerprint\n')
  blob(join(t, 'debug', 'deps', 'libengine.rlib'), kb)
  blob(join(t, 'debug', 'engine'), kb / 2)
  age(t, hoursAgo)
}
const engineWt = join(home, 'dev', 'engine-worktrees', 'perf')
git(engine).worktreeAdd(engineWt, { branch: 'perf', startPoint: 'main' })
cargoTarget(engineWt, 24 * 30, 4096)
cargoTarget(engine, 2, 2048)

// dev/keep: the config ignores it, so nothing in it is a candidate.
const keep = repo('keep', { 'README.md': '# keep\n' })
const keepWt = join(home, 'dev', 'keep-worktrees', 'old')
git(keep).worktreeAdd(keepWt, { branch: 'old', startPoint: 'main' })

// VS Code state for folders that are gone. One holds a chat: deleting it loses that history.
const storage = join(home, 'vscode', 'Code', 'User', 'workspaceStorage')
const gone = (hash, folder) => {
  write(
    join(storage, hash, 'workspace.json'),
    JSON.stringify({ folder: `file://${join(home, 'dev', folder)}` }),
  )
  blob(join(storage, hash, 'state.vscdb'), 300)
  return join(storage, hash)
}
gone('4f1c2a9e0b7d', 'deleted-prototype')
const chat = gone('9a8b7c6d5e4f', 'old-spike')
write(
  join(chat, 'chatSessions', 'session-1.json'),
  JSON.stringify({ version: 3, requests: [{ message: { text: 'why is this test flaky?' } }] }),
)
// One for a folder that is still there, which the plugin leaves alone.
write(join(storage, '0d0e0f101112', 'workspace.json'), JSON.stringify({ folder: `file://${app}` }))

// The config: the repositories as targets, an ignore entry and a shorter idle
// time for cargo. Plugins that read state outside the home folder (a running
// Orca, Docker or Ollama, toolchains on the system) are switched off, so the
// demo sees only what this script made.
const off = { enabled: false }
write(
  join(home, '.config', 'workstation-cleaner', 'config.json'),
  JSON.stringify(
    {
      targets: ['~/dev/app', '~/dev/engine', '~/dev/keep'],
      ignore: ['~/dev/keep', '~/dev/keep-worktrees'],
      plugins: {
        cargo: { idleHours: 48 },
        orca: off,
        docker: off,
        ollama: off,
        toolchains: off,
      },
    },
    null,
    2,
  ) + '\n',
)

// Runs a command with the demo home's environment and nothing else of the
// caller's, so no variable of the real home leaks in.
const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local', 'share'),
  XDG_CACHE_HOME: join(home, '.cache'),
  XDG_STATE_HOME: join(home, '.local', 'state'),
  VSCODE_APPDATA: join(home, 'vscode'),
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  npm_config_prefix: join(home, 'npm'),
  CARGO_HOME: join(home, '.cargo'),
  RUSTUP_HOME: join(home, '.rustup'),
  NVM_DIR: join(home, '.nvm'),
  VOLTA_HOME: join(home, '.volta'),
  GIT_CONFIG_NOSYSTEM: '1',
}
const quote = (v) => `'${v.replace(/'/g, `'\\''`)}'`
const run = join(home, 'demo-run.sh')
writeFileSync(
  run,
  '#!/bin/sh\n# usage: demo-run.sh <command...>  runs it with the demo home as HOME and every XDG folder\n' +
    `exec env -i ${Object.entries(env)
      .map(([k, v]) => `${k}=${quote(v)}`)
      .join(' ')} "$@"\n`,
)
chmodSync(run, 0o755)
process.stdout.write(`demo home: ${home}\nrun with:  ${run} <command...>\n`)
