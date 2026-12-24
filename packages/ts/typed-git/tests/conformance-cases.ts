/**
 * The typed-git conformance suite's inputs, written by hand.
 * `conformance-write.ts` runs each through `conformance.ts` and writes the
 * suite with the expected values this package gives.
 *
 * A verb case names a public `Git` method, its positional `args` (TypeScript's
 * order and spelling; `null` for an argument left out), its `options` (the
 * method's options and the call's `env`, `config` and `timeoutMs`, camelCase),
 * and the `replies` git gives, one per call in order.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { REVERT_ONLY_MARKERS } from '../src/verbs.ts'
import type { Reply } from './conformance.ts'

export interface CaseInput {
  name: string
  input: Record<string, unknown>
  platforms?: string[]
  skip?: Record<string, string>
}

export interface SectionInput {
  description: string
  cases: CaseInput[]
}

// ---------------------------------------------------------------- helpers

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const D = 'd'.repeat(40)
const S256 = 'e'.repeat(64)

const ok = (stdout = '', stderr?: string): Reply =>
  stderr === undefined ? { stdout } : { stdout, stderr }
const exit = (exitCode: number, stderr = '', stdout?: string): Reply =>
  stdout === undefined ? { exitCode, stderr } : { exitCode, stderr, stdout }

const NOT_A_REPO = exit(
  128,
  'fatal: not a git repository (or any of the parent directories): .git\n',
)
const NO_REMOTE = exit(2, "error: No such remote 'upstream'\n")
const UNREACHABLE = exit(
  128,
  'ssh: Could not resolve hostname example.invalid: Name or service not known\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n',
)
const AUTH = exit(
  128,
  "remote: Invalid username or token.\nfatal: Authentication failed for 'https://github.com/acme/widgets.git/'\n",
)
const BAD_REV = exit(128, "fatal: bad revision 'nope'\n")
/** `rev-parse --git-path` answering `revertOnly`'s markers, under `<root>/.git`. */
const MARKERS = ok(REVERT_ONLY_MARKERS.map((m) => `<root>/.git/${m}\n`).join(''))

const AMBIGUOUS = exit(
  128,
  "fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'\n",
)

interface VerbOpts {
  options?: Record<string, unknown>
  replies?: Reply[]
  client?: Record<string, unknown>
  fs?: Record<string, unknown>
  platforms?: string[]
  skip?: Record<string, string>
}

/** A verb case: `method(...args, options)` against `replies`. */
function v(name: string, method: string, args: unknown[] = [], o: VerbOpts = {}): CaseInput {
  const input: Record<string, unknown> = { method }
  if (args.length > 0) input['args'] = args
  if (o.options !== undefined) input['options'] = o.options
  if (o.replies !== undefined) input['replies'] = o.replies
  if (o.client !== undefined) input['client'] = o.client
  if (o.fs !== undefined) input['fs'] = o.fs
  const c: CaseInput = { name, input }
  if (o.platforms !== undefined) c.platforms = o.platforms
  if (o.skip !== undefined) c.skip = o.skip
  return c
}

/** A case with one value that starts with `-`: most are refused before git runs. */
const dash = (name: string, method: string, args: unknown[], options?: Record<string, unknown>) =>
  v(
    `${method} with a ${name} that starts with -`,
    method,
    args,
    options === undefined ? {} : { options },
  )

const UNIX = ['unix']

// ---------------------------------------------------------------- URL readers

const URLS = [
  'git@github.com:acme/widgets.git',
  'https://github.com/acme/widgets',
  'https://github.com/acme/widgets.git',
  'https://github.com/acme/widgets/',
  'http://github.com/acme/widgets',
  'ssh://git@github.com/acme/widgets.git',
  'ssh://git@github.com:22/acme/widgets.git',
  'ssh://git@ssh.github.com:443/acme/widgets.git',
  'git+ssh://git@github.com/acme/widgets.git',
  'ssh+git://git@github.com/acme/widgets.git',
  'git://github.com/acme/widgets.git',
  'github:acme/widgets',
  'acme/widgets',
  'https://www.github.com/acme/widgets',
  'https://GitHub.com/Acme/Widgets.git',
  'https://notssh.github.com.example/acme/widgets',
  'https://gitlab.com/group/sub/project.git',
  'git@gitlab.com:group/sub/project.git',
  'https://gitlab.com/acme/widgets',
  'gitlab:acme/widgets',
  'https://bitbucket.org/acme/widgets.git',
  'git@bitbucket.org:acme/widgets.git',
  'https://gist.github.com/acme/0123456789abcdef',
  'https://git.example.com/acme/widgets.git',
  'https://git.example.com:8443/acme/widgets.git',
  'git@git.example.com:acme/widgets.git',
  'ssh://git@git.example.com:2222/acme/widgets.git',
  'ssh://git.example.com/acme/widgets',
  'git@work:acme/widgets.git',
  'work:acme/widgets.git',
  'https://user:token@github.com/acme/widgets.git',
  'https://github.com/acme/widgets.git#main',
  'https://github.com/acme/widgets#v1.2.3',
  'git@github.com:acme/widgets.git#feature/x',
  'https://github.com/acme',
  'https://github.com/',
  'https://github.com/acme/widgets/tree/main',
  'https://github.com/acme/widgets.git.git',
  '/srv/git/widgets.git',
  './widgets',
  '../widgets.git',
  'file:///srv/git/widgets.git',
  'C:\\repos\\widgets',
  'widgets',
  '',
  '   ',
  ' git@github.com:acme/widgets.git ',
  'https://github.com/acme/wid gets',
  'https://github.com/ac%20me/widgets',
  'https://[::1]/acme/widgets.git',
  'ssh://git@[::1]:2222/acme/widgets.git',
  'git@[::1]:acme/widgets.git',
  'https://github.com:443/acme/widgets',
  'HTTPS://GITHUB.COM/acme/widgets',
  'ssh://github.com/acme/widgets',
  'git@github.com:/acme/widgets.git',
  'git@github.com:acme/widgets.git/',
  'git@github.com:acme',
  'https://github.com/acme/widgets?tab=readme',
  'https://github.com/acme/.github',
  'https://github.com/acme/widgets.js',
  'https://dev.azure.com/acme/project/_git/widgets',
  'git@ssh.dev.azure.com:v3/acme/project/widgets',
  'https://sr.ht/~acme/widgets',
  'https://git.sr.ht/~acme/widgets',
  'mailto:acme@example.com',
  'not a url',
  'github:acme/widgets#v1',
  'github:acme/wid%+1',
  'gitlab:group/sub/repo',
  'bitbucket:team/repo',
  'sourcehut:~u/r',
  'gist:abc123',
  'git+https://github.com/acme/widgets.git',
  'git@github.acme.com:acme/widgets.git',
  'https://github.acme.com/acme/widgets.git',
  'https://GitHub.Acme.com/acme/widgets',
  'git@forge.example.com:team/app.git',
  'https://forge.example.com:3000/team/app.git',
  'ssh://git@forge.example.com:2222/team/app',
  'https://notgithub.com/acme/widgets.git',
  'git@notgithub.com:acme/widgets.git',
  'https://gitlab.com/acme/platform/api',
  'https://gitlab.com/acme/platform/api.git',
  'git@gitlab.com:acme/platform/api.git',
  'https://git.example.com/acme/platform/api.git',
  '/srv/git/repo.git',
  'file:///srv/git/a/b.git',
  'https://host/only',
  'https://GITHUB.COM/Acme/Widgets',
  'git@GitHub.com:Acme/Widgets.git',
  'https://github.com/acme/widgets/pull/12',
  'https://bitbucket.org/team/repo.git',
  'git@bitbucket.org:team/repo.git',
  'https://git.sr.ht/~user/repo',
  'git@git.sr.ht:~user/repo',
  'https://gist.github.com/abc123',
  'https://www.gitlab.com/g/r.git',
  'github-work:acme/widgets.git',
  'git@github-work:acme/widgets.git',
  'C:/src/acme/widgets.git',
  'C:\\src\\acme\\widgets.git',
  'c:acme/widgets.git',
  'git@c:acme/widgets.git',
  'https://user:pw@host/a/b/',
  // A user or password with an unescaped `@`. The secrets are made up.
  'https://user:made@up@git.example.com/acme/widgets.git',
  'https://user:made@up:x@git.example.com:8443/acme/widgets.git',
  'https://made@up@git.example.com/acme/widgets.git',
  'https://user:made@up@github.com/acme/widgets.git',
  'https://user:made@up@/acme/widgets.git',
  'ssh://me@corp.example@git.example.com:2222/acme/widgets.git',
  'https://user:pw@git.example.com/acme/wid@gets.git',
  'https://github.com/acme/widgets.git/',
  'github.com:acme/widgets.git',
  'ssh://git@git.example.com:2222/owner/repo.git',
  'https://github.com/acme/wid%20gets',
  'git@github.com:acme/widgets.git#main',
  'https://github.com/acme/widgets/blob/main/README.md',
  'git+ssh://git@github-work/acme/widgets.git',
  'ssh+git://git@github-work/acme/widgets.git',
  'user@host/owner/repo',
  'https://user@github.com/acme/widgets.git',
  '  git@github.com:acme/widgets.git  ',
  'https://github.com:8443/acme/widgets.git',
  'git@github.com:acme/widgets',
  'https://gitlab.com/g/r/-/tree/main',
  'https://github.com/acme/widgets.git#v1.0.0',
  'https://[::1]/a/b.git',
  'git@[::1]:a/b.git',
  'https://ex.com/a/b.git?x=1',
  'https://example.com/a/b%2Fc',
  'acme/widgets/extra',
  './a/b',
  '.acme/widgets',
  '@scope/pkg',
  'acme/widgets#feat/x',
  'HTTPS://GitHub.com/acme/widgets',
  'git@gitlab.com:g/s/r.git',
  'https://gitlab.com/g/s/r/-/merge_requests/1',
  'https://bitbucket.org/team/repo/get/x.tar.gz',
  'https://github.com/acme/widgets/archive/x.tar.gz',
  'gitlab:g/r#ref',
  'https://git.sr.ht/~u/r/archive/x.tar.gz',
  'git@github.com:acme/wid@gets.git',
  'not a git url',
  'github:widgets',
  'acme/widgets#v1',
  'https://gist.github.com/alice/abc123',
  'git@gitlab.com:group/sub/app.git',
  'https://bitbucket.org/a/b#dev',
  'https://git.sr.ht/~u/proj',
  'sourcehut:~u/proj',
  'github:acme/widgets#feat/x',
  'https://ghe.example.com/o/r',
]

const urlCases = (key = 'url'): CaseInput[] =>
  URLS.map((url) => ({ name: JSON.stringify(url), input: { [key]: url } }))

const REPO_REFS: [string, string?][] = [
  ['acme/widgets'],
  ['acme/widgets', 'ssh'],
  ['github:acme/widgets'],
  ['acme/widgets#main'],
  ['acme/widgets#main', 'ssh'],
  ['https://github.com/acme/widgets'],
  ['https://github.com/acme/widgets.git#v1.0.0'],
  ['git@github.com:acme/widgets.git', 'https'],
  ['git@github.com:acme/widgets.git', 'ssh'],
  ['https://gitlab.com/group/sub/project'],
  ['gitlab:acme/widgets', 'ssh'],
  ['bitbucket:acme/widgets'],
  ['https://git.example.com/acme/widgets'],
  ['https://git.example.com/acme/widgets', 'ssh'],
  ['git@git.example.com:acme/widgets.git'],
  ['acme'],
  [''],
  ['acme/widgets/extra'],
  ['./local/path'],
  ['/abs/path'],
  ['acme/-widgets'],
  ['-acme/widgets'],
  ['acme/widgets#'],
  ['acme/widgets#-x'],
  ['  acme/widgets  '],
  ['Acme/Widgets'],
  ['https://github.com/acme/widgets.git'],
  ['git@github.com:acme/widgets.git'],
  ['ssh://git@github.com/acme/widgets.git'],
  ['github:acme/widgets', 'ssh'],
  ['https://github.com/acme/widgets/pull/12'],
  ['https://github.com/acme/widgets/pull/12/files?diff=split#r1'],
  ['https://github.com/acme/widgets/issues/3'],
  ['https://github.com/acme/widgets/blob/main/README.md'],
  ['https://github.com/acme/widgets/'],
  ['https://github.com/acme/widgets/tree/main/docs'],
  ['https://github.com/acme/widgets#v1.0'],
  ['https://gitlab.com/acme/platform/api/-/merge_requests/12'],
  ['https://gitlab.com/acme/platform/api/-/tree/main'],
  ['https://gitlab.com/group/proj/-/issues/3'],
  ['https://github.com/acme/widgets/blob/main/-/notes.md'],
  ['https://gitlab.com/group/proj'],
  ['/Users/x/repo'],
  ['https://ghe.example.com/o/r/-/x'],
  ['https://ghe.example.com/o/r'],
  ['  '],
  ['  HTTPS://GitHub.com/Acme/Widgets/pull/1  '],
  ['github:widgets'],
  ['gist:abc123'],
  ['https://gist.github.com/alice/abc123'],
  ['git@bitbucket.org:team/app.git#dev'],
  ['git.example@github.com:acme/widgets'],
  ['\ufeffacme/widgets'],
  ['https://github.com/acme/widgets\n/pull/1'],
]

const READ_REMOTES: [string, Record<string, string>?][] = [
  ['ssh://me@corp.example@github-work/acme/widgets.git', { 'github-work': 'github.com' }],
  ['git@github.com:acme/widgets.git'],
  ['git@work:acme/widgets.git', { work: 'github.com' }],
  ['git@work:acme/widgets.git', { work: 'git.example.com' }],
  ['git@work:acme/widgets.git'],
  // ssh matches a `Host` pattern by letter case.
  ['git@GitHub-Work:acme/widgets.git', { 'GitHub-Work': 'github.com' }],
  ['ssh://git@GitHub-Work:22/acme/widgets', { 'GitHub-Work': 'github.com' }],
  ['git@GitHub-Work:acme/widgets.git', { 'github-work': 'github.com' }],
  ['work:acme/widgets.git', { work: 'github.com' }],
  ['ssh://git@work/acme/widgets.git', { work: 'github.com' }],
  ['ssh://git@work:2222/acme/widgets.git', { work: 'git.example.com' }],
  ['git@work:group/sub/project.git', { work: 'gitlab.com' }],
  ['git@work:group/sub/project.git', { work: 'git.example.com' }],
  ['https://work/acme/widgets.git', { work: 'github.com' }],
  ['git@gh-work:acme/widgets.git', { 'gh-work': 'ssh.github.com' }],
  ['git@work:acme/widgets.git', { work: 'GitHub.COM' }],
  ['git@github.com:acme/widgets.git', { 'github.com': 'elsewhere.example' }],
  ['/srv/git/widgets.git', { work: 'github.com' }],
  [
    'git@github-work:acme/widgets.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'git@github.com-work:o/r.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'git@gl:group/sub/repo.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'ssh://git@forge:2222/team/app.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'https://github-work/acme/widgets',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'git@other:a/b.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'git+ssh://git@github-work/acme/widgets.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'git@forge:/team/app.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    'git@github.com:acme/widgets.git',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
  [
    '/local/path',
    {
      'github-work': 'ssh.github.com',
      'github.com-work': 'github.com',
      gl: 'www.gitlab.com',
      forge: 'Git.Example.com',
    },
  ],
]

const SAME_REPO: [Record<string, unknown>, Record<string, unknown>][] = [
  [
    { owner: 'acme', repo: 'widgets' },
    { owner: 'acme', repo: 'widgets' },
  ],
  [
    { owner: 'Acme', repo: 'Widgets' },
    { owner: 'acme', repo: 'widgets' },
  ],
  [
    { owner: 'acme', repo: 'widgets', host: 'github.com' },
    { owner: 'acme', repo: 'widgets' },
  ],
  [
    { owner: 'acme', repo: 'widgets', host: 'github.com' },
    { owner: 'acme', repo: 'widgets', host: 'GitHub.com' },
  ],
  [
    { owner: 'acme', repo: 'widgets', host: 'github.com' },
    { owner: 'acme', repo: 'widgets', host: 'gitlab.com' },
  ],
  [
    { owner: 'acme', repo: 'widgets' },
    { owner: 'acme', repo: 'gadgets' },
  ],
  [
    { owner: 'acme', repo: 'widgets' },
    { owner: 'other', repo: 'widgets' },
  ],
  [
    { owner: 'group/sub', repo: 'project' },
    { owner: 'GROUP/sub', repo: 'project' },
  ],
]

// ---------------------------------------------------------------- failures

/**
 * Why Rust skips a run whose output was cut short: command-seam's twins part
 * there. The Rust one reports it as its own `output-incomplete` kind and an
 * exited result carries no error text; the TypeScript one reports `exit`,
 * with the runner's error as the message. See `GitFailureKind::OutputIncomplete`.
 */
const OUTPUT_INCOMPLETE_SKIP = {
  rust: 'command-seam: Rust reports output cut short as kind output-incomplete with no error text on an exited result; TypeScript reports exit with the runner error',
}

const CLASSIFY: [string, Reply, string[]?][] = [
  ['not a repository', NOT_A_REPO],
  ['not a repository, in any case', exit(128, 'fatal: Not A Git Repository\n')],
  ['no such remote, named', NO_REMOTE],
  ['no such remote, unnamed', exit(2, 'error: No such remote\n')],
  [
    'a path that is no remote',
    exit(
      128,
      "fatal: 'upstream' does not appear to be a git repository\nfatal: Could not read from remote repository.\n",
    ),
  ],
  ['an unresolvable host', UNREACHABLE],
  [
    'a refused connection',
    exit(
      128,
      "fatal: unable to access 'https://git.example.com/acme/widgets.git/': Failed to connect to git.example.com port 443 after 3 ms: Couldn't connect to server\n",
    ),
  ],
  [
    'a local file git may not read is not an unreachable remote',
    exit(128, "fatal: unable to access '/home/a/.gitconfig': Permission denied\n"),
  ],
  ['authentication failed', AUTH],
  [
    'ssh publickey denied',
    exit(
      128,
      'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n',
    ),
  ],
  [
    'no username',
    exit(
      128,
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
    ),
  ],
  [
    'HTTP 401',
    exit(
      128,
      "fatal: unable to access 'https://git.example.com/a/b.git/': The requested URL returned error: 401\n",
    ),
  ],
  [
    'HTTP 403',
    exit(
      128,
      "fatal: unable to access 'https://git.example.com/a/b.git/': The requested URL returned error: 403\n",
    ),
  ],
  [
    'HTTP 404',
    exit(
      128,
      "fatal: unable to access 'https://git.example.com/a/b.git/': The requested URL returned error: 404\n",
    ),
  ],
  [
    'HTTP 500',
    exit(
      128,
      "fatal: unable to access 'https://git.example.com/a/b.git/': The requested URL returned error: 500\n",
    ),
  ],
  [
    'a TLS failure',
    exit(
      128,
      "fatal: unable to access 'https://git.example.com/a/b.git/': SSL certificate problem: certificate has expired\n",
    ),
  ],
  ['a plain exit', exit(1, "error: pathspec 'nope' did not match any file(s) known to git\n")],
  ['an exit with only stdout', exit(1, '', 'nothing to commit, working tree clean\n')],
  ['an exit with no output', exit(3)],
  ['an exit with blank lines first', exit(1, '\n\n  \nfatal: something broke\nmore\n')],
  ['an exit with CRLF', exit(128, 'fatal: bad object HEAD\r\n')],
  ['a translated message', exit(128, 'fatal: kein Git-Repository\n')],
  ['a timeout', { stopped: 'timeout', error: 'spawnSync git ETIMEDOUT', signal: 'SIGKILL' }],
  [
    'the output cap',
    { stopped: 'output', error: 'stdout maxBuffer length exceeded', signal: 'SIGKILL' },
  ],
  ['a signal', { stopped: 'signal', signal: 'SIGTERM' }],
  ['an abort', { stopped: 'abort', error: 'aborted' }],
  [
    'exit 0 with output cut short',
    { exitCode: 0, stdout: 'partial', outputIncomplete: true, error: 'a pipe was held open' },
  ],
  ['a failure with a config prefix in argv', NOT_A_REPO, ['-c', 'core.fsmonitor=false', 'status']],
]

// ---------------------------------------------------------------- parsers

const STATUS_V2 = [
  [
    'a clean branch with an upstream',
    `# branch.oid ${A}\x00# branch.head main\x00# branch.upstream origin/main\x00# branch.ab +2 -1\x00`,
  ],
  ['an unborn branch', '# branch.oid (initial)\x00# branch.head main\x00'],
  ['a detached head', `# branch.oid ${A}\x00# branch.head (detached)\x00`],
  ['an ordinary change', `1 .M N... 100644 100644 100644 ${A} ${A} a.txt\x00`],
  ['a staged add', `1 A. N... 000000 100644 100644 ${'0'.repeat(40)} ${A} new file.txt\x00`],
  ['both staged and unstaged', `1 MM N... 100644 100644 100644 ${A} ${B} both.txt\x00`],
  ['a type change', `1 T. N... 100644 120000 120000 ${A} ${B} link\x00`],
  ['a rename', `2 R. N... 100644 100644 100644 ${A} ${A} R100 new.txt\x00old.txt\x00`],
  ['a copy with a score', `2 C. N... 100644 100644 100644 ${A} ${A} C75 copy.txt\x00orig.txt\x00`],
  ['an unmerged path', `u UU N... 100644 100644 100644 100644 ${A} ${B} ${C} conflict.txt\x00`],
  [
    'each conflict code',
    ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']
      .map((xy, n) => `u ${xy} N... 100644 100644 100644 100644 ${A} ${B} ${C} c${n}.txt\x00`)
      .join(''),
  ],
  ['untracked and ignored', '? new.txt\x00! build/\x00'],
  ['a submodule with every flag', `1 .M SCMU 160000 160000 160000 ${A} ${A} sub\x00`],
  ['a submodule with a changed commit only', `1 .M SC.. 160000 160000 160000 ${A} ${A} sub\x00`],
  ['a path with spaces at both ends', `1 .M N... 100644 100644 100644 ${A} ${A}  spaced \x00`],
  ['a path with a newline', `1 .M N... 100644 100644 100644 ${A} ${A} line\nbreak\x00`],
  ['a path with CR', `1 .M N... 100644 100644 100644 ${A} ${A} cr\r\x00`],
  [
    'a rename whose new name has a space',
    `2 R. N... 100644 100644 100644 ${A} ${A} R87 a b.txt\x00a.txt\x00`,
  ],
  [
    'a rename with a score of 0',
    `2 R. N... 100644 100644 100644 ${A} ${A} R0 new.txt\x00old.txt\x00`,
  ],
  [
    'a rename with a score over 100',
    `2 R. N... 100644 100644 100644 ${A} ${A} R101 new.txt\x00old.txt\x00`,
  ],
  [
    'a rename with a zero-padded score',
    `2 R. N... 100644 100644 100644 ${A} ${A} R087 new.txt\x00old.txt\x00`,
  ],
  ['a header with no value', '# branch.head\x00'],
  ['an unknown header', '# stash 3\x00# branch.oid ' + A + '\x00'],
  ['an unreadable branch.ab', `# branch.ab 2 1\x00`],
  ['an unknown record type is skipped', `x something\x00? kept.txt\x00`],
  ['empty output', ''],
  ['too few fields', `1 .M N... 100644 100644 100644 ${A}\x00`],
  ['an unknown XY code', `1 .Z N... 100644 100644 100644 ${A} ${A} a.txt\x00`],
  ['an XY of one letter', `1 M N... 100644 100644 100644 ${A} ${A} a.txt\x00`],
  ['an unknown conflict code', `u MM N... 100644 100644 100644 100644 ${A} ${B} ${C} c.txt\x00`],
  ['a rename without its source', `2 R. N... 100644 100644 100644 ${A} ${A} R100 new.txt\x00`],
  [
    'a rename with a bad score',
    `2 R. N... 100644 100644 100644 ${A} ${A} X100 new.txt\x00old.txt\x00`,
  ],
  ['a rename with an empty path', `2 R. N... 100644 100644 100644 ${A} ${A} R100 \x00old.txt\x00`],
  [
    'a mix of everything',
    `# branch.oid ${A}\x00# branch.head feature\x00# branch.upstream origin/feature\x00# branch.ab +0 -3\x002 R. N... 100644 100644 100644 ${A} ${A} R100 b.txt\x00a.txt\x001 .M N... 100644 100644 100644 ${A} ${A} c.txt\x00u AA N... 000000 100644 100644 100644 ${'0'.repeat(40)} ${B} ${C} d.txt\x00? e.txt\x00`,
  ],
]

const REF_ROWS: [string, string[]][] = [
  ['rows', [`${A}\trefs/heads/main`, `${B}\trefs/tags/v1`]],
  ['a row without a tab is skipped', ['garbage', `${A}\trefs/heads/main`]],
  ['a row starting with a tab is skipped', [`\trefs/heads/x`]],
  ['a ref with a tab keeps it', [`${A}\trefs/heads/a\tb`]],
  ['no rows', []],
  ['an empty row', ['']],
]

const VERSIONS = [
  'git version 2.50.1',
  'git version 2.39.3 (Apple Git-146)',
  'git version 2.45.1.windows.1',
  'git version 2.34',
  'git version 2.55.0\n',
  '  git version 2.40.0  \nmore\n',
  'git version 2.40.0\r\n',
  'git version 3.0.0-rc1',
  'git version 2',
  'version 2.50.1',
  'git  version 2.50.1',
  '',
  'git version abc',
]

// ---------------------------------------------------------------- verbs

const sections: Record<string, SectionInput> = {}

sections['verb_refs'] = {
  description:
    'Ref and revision queries: rev-parse, symbolic-ref, branch listing and cat-file -e. Every verb case runs one public client method over a fake runner; see the README for the input and expect shapes.',
  cases: [
    v('revParse trims its output', 'revParse', ['--show-prefix'], { replies: [ok('sub/dir/\n')] }),
    v(
      'revParse with several arguments',
      'revParse',
      ['--abbrev-ref', '--symbolic-full-name', '@{u}'],
      { replies: [ok('origin/main\n')] },
    ),
    v('revParse fails on a revision that does not resolve', 'revParse', ['--verify', 'nope'], {
      replies: [exit(128, 'fatal: Needed a single revision\n')],
    }),
    v('revParse fails outside a repository', 'revParse', ['HEAD'], { replies: [NOT_A_REPO] }),
    v('revParse empty output', 'revParse', ['--show-prefix'], { replies: [ok('\n')] }),
    v('resolveRef', 'resolveRef', ['HEAD'], { replies: [ok(`${A}\n`)] }),
    v('resolveRef of a missing ref is null', 'resolveRef', ['refs/heads/nope'], {
      replies: [exit(1)],
    }),
    v('resolveRef outside a repository fails', 'resolveRef', ['HEAD'], { replies: [NOT_A_REPO] }),
    v('resolveRef with a peel suffix', 'resolveRef', ['v1^{commit}'], { replies: [ok(`${B}\n`)] }),
    dash('ref', 'resolveRef', ['-q']),
    v('resolveRef with CRLF', 'resolveRef', ['HEAD'], { replies: [ok(`${A}\r\n`)] }),
    v('hasHistory true', 'hasHistory', [], { replies: [ok(`${A}\n`)] }),
    v('hasHistory false on an unborn branch', 'hasHistory', [], { replies: [exit(1)] }),
    v('hasHistory outside a repository fails', 'hasHistory', [], { replies: [NOT_A_REPO] }),
    v('headRef', 'headRef', [], { replies: [ok('main\n')] }),
    v('headRef detached', 'headRef', [], { replies: [ok('HEAD\n')] }),
    v('headRef unborn', 'headRef', [], {
      replies: [
        exit(
          128,
          "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.\n",
        ),
      ],
    }),
    v('headRef outside a repository', 'headRef', [], { replies: [NOT_A_REPO] }),
    v('symbolicRef', 'symbolicRef', ['HEAD'], { replies: [ok('refs/heads/main\n')] }),
    v('symbolicRef of a detached HEAD is null', 'symbolicRef', ['HEAD'], {
      replies: [exit(128, 'fatal: ref HEAD is not a symbolic ref\n')],
    }),
    v('symbolicRef outside a repository', 'symbolicRef', ['HEAD'], { replies: [NOT_A_REPO] }),
    dash('ref', 'symbolicRef', ['--short']),
    v('currentBranch', 'currentBranch', [], { replies: [ok('feature/x\n')] }),
    v('currentBranch detached is null', 'currentBranch', [], { replies: [ok('\n')] }),
    v('currentBranch with no output is null', 'currentBranch', [], { replies: [ok('')] }),
    v('currentBranch outside a repository fails', 'currentBranch', [], { replies: [NOT_A_REPO] }),
    v('branches', 'branches', [], { replies: [ok('refs/heads/main\nrefs/heads/feature/x\n')] }),
    v('branches matching a pattern', 'branches', ['feat*'], {
      replies: [ok('refs/heads/feature/x\n')],
    }),
    v('branches on a detached HEAD', 'branches', [], {
      replies: [ok('(HEAD detached at 1a2b3c4)\nrefs/heads/main\n')],
    }),
    v('branches during a rebase', 'branches', [], {
      replies: [ok('(no branch, rebasing topic)\nrefs/heads/main\nrefs/heads/topic\n')],
    }),
    v('branches none', 'branches', [], { replies: [ok('')] }),
    v('branches with CRLF and blank lines', 'branches', [], {
      replies: [ok('refs/heads/main\r\n\r\nrefs/heads/dev\r\n')],
    }),
    dash('pattern', 'branches', ['-r']),
    v('branchExists', 'branchExists', ['main'], { replies: [ok('refs/heads/main\n')] }),
    v('branchExists false', 'branchExists', ['nope'], { replies: [ok('')] }),
    v('branchExists is an exact match', 'branchExists', ['feat'], {
      replies: [ok('refs/heads/feature\n')],
    }),
    dash('branch', 'branchExists', ['-d']),
    v('objectExists', 'objectExists', [A], { replies: [ok()] }),
    v('objectExists false', 'objectExists', [A], { replies: [exit(1)] }),
    v('objectExists outside a repository', 'objectExists', [A], { replies: [NOT_A_REPO] }),
    dash('rev', 'objectExists', ['-t']),
  ],
}

sections['verb_repo'] = {
  description:
    'Repository location, the git version, and the raw escape hatch. Paths git prints are returned as given on unix; those cases are unix-only.',
  cases: [
    v('topLevel', 'topLevel', [], { replies: [ok('/repo\n')], platforms: UNIX }),
    v('topLevel keeps a space that ends the name', 'topLevel', [], {
      replies: [ok('/repo \n')],
      platforms: UNIX,
    }),
    v('topLevel outside a repository is null', 'topLevel', [], { replies: [NOT_A_REPO] }),
    v('topLevel in a bare repository is null', 'topLevel', [], {
      replies: [exit(128, 'fatal: this operation must be run in a work tree\n')],
    }),
    v('gitCommonDir', 'gitCommonDir', [], { replies: [ok('/repo/.git\n')], platforms: UNIX }),
    v('gitCommonDir outside a repository', 'gitCommonDir', [], { replies: [NOT_A_REPO] }),
    v('gitDir', 'gitDir', [], { replies: [ok('/repo/.git/worktrees/wt\n')], platforms: UNIX }),
    v('gitDir outside a repository', 'gitDir', [], { replies: [NOT_A_REPO] }),
    v('mainCheckout of a checkout', 'mainCheckout', [], {
      replies: [ok('/repo/.git\n')],
      platforms: UNIX,
    }),
    v('mainCheckout of a bare repository', 'mainCheckout', [], {
      replies: [ok('/srv/repo.git\n')],
      platforms: UNIX,
    }),
    v('mainCheckout of a common dir not named .git', 'mainCheckout', [], {
      replies: [ok('/srv/store/modules/x\n')],
      platforms: UNIX,
    }),
    v('mainCheckout outside a repository', 'mainCheckout', [], { replies: [NOT_A_REPO] }),
    v('gitPath', 'gitPath', ['MERGE_HEAD'], {
      replies: [ok('/repo/.git/MERGE_HEAD\n')],
      platforms: UNIX,
    }),
    v('gitPath outside a repository fails', 'gitPath', ['index'], { replies: [NOT_A_REPO] }),
    dash('name', 'gitPath', ['--x']),
    v('gitPaths', 'gitPaths', [['MERGE_HEAD', 'rebase-merge', 'hooks']], {
      replies: [ok('/repo/.git/MERGE_HEAD\n/repo/.git/rebase-merge\n/repo/.git/hooks\n')],
      platforms: UNIX,
    }),
    v('gitPaths with too few lines fails', 'gitPaths', [['MERGE_HEAD', 'hooks']], {
      replies: [ok('/repo/.git/MERGE_HEAD\n')],
    }),
    v('gitPaths with too many lines fails', 'gitPaths', [['hooks']], { replies: [ok('/a\n/b\n')] }),
    v('gitPaths of no names is refused', 'gitPaths', [[]]),
    dash('name', 'gitPaths', [['ok', '-x']]),
    v('version, pinned', 'version', []),
    v('version, probed', 'version', [], {
      client: { gitVersion: null },
      replies: [ok('git version 2.39.3 (Apple Git-146)\n')],
    }),
    v('version, probed, unreadable', 'version', [], {
      client: { gitVersion: null },
      replies: [ok('not git\n')],
    }),
    v('version, probed, not installed', 'version', [], {
      client: { gitVersion: null },
      replies: [{ stopped: 'spawn', error: 'spawnSync git ENOENT' }],
    }),
    v('raw returns the result whatever the exit', 'raw', [['status', '--short']], {
      replies: [exit(1, 'oops\n', 'out\n')],
    }),
    v('raw passes stdin', 'raw', [['hash-object', '--stdin']], {
      options: { input: 'hello\n' },
      replies: [ok(`${A}\n`)],
    }),
    v('rawChecked returns the result', 'rawChecked', [['status']], { replies: [ok('clean\n')] }),
    v('rawChecked fails on an exit', 'rawChecked', [['status']], { replies: [NOT_A_REPO] }),
    v('rawChecked fails on output cut short', 'rawChecked', [['status']], {
      replies: [{ stdout: 'part', outputIncomplete: true, error: 'held open' }],
      skip: OUTPUT_INCOMPLETE_SKIP,
    }),
    v('rawBytes keeps stdout', 'rawBytes', [['cat-file', 'blob', A]], { replies: [ok('bytes\n')] }),
    v('raw with client settings', 'raw', [['status']], {
      client: {
        gitDir: '/srv/repo.git',
        workTree: '/repo',
        env: { GIT_TRACE: '1', GIT_DIR: null },
        config: [['core.fsmonitor', 'false']],
        timeoutMs: 5000,
      },
      options: {
        env: { GIT_TRACE: '0', LANG: 'C' },
        config: [['color.ui', 'never']],
        timeoutMs: 1000,
      },
      replies: [ok()],
    }),
    v('a client config key without a dot is refused', 'rawChecked', [['status']], {
      client: { config: [['nodot', 'x']] },
    }),
    v('a call config key with = is refused', 'resolveRef', ['HEAD'], {
      options: { config: [['a.b=c', 'x']] },
    }),
    v('a call config key that starts with - is refused', 'resolveRef', ['HEAD'], {
      options: { config: [['-a.b', 'x']] },
    }),
    v('a call config key with a newline is refused', 'resolveRef', ['HEAD'], {
      options: { config: [['a.b\nc', 'x']] },
    }),
    v('client settings reach a verb', 'currentBranch', [], {
      client: {
        gitDir: '/srv/repo.git',
        workTree: '/repo',
        env: { A_VAR: 'client', B_VAR: 'client' },
        config: [['k.one', '1']],
        timeoutMs: 9000,
      },
      options: { env: { B_VAR: 'call', C_VAR: null }, config: [['k.two', '2']] },
      replies: [ok('main\n')],
    }),
  ],
}

sections['verb_status'] = {
  description:
    'Status, the index, ignore and attribute queries, and the work-tree writes (add, rm --cached, restore, checkout-index, clean, reset, checkout).',
  cases: [
    v('statusPorcelain', 'statusPorcelain', [], { replies: [ok(' M a.txt\n?? b.txt\n')] }),
    v('statusPorcelain clean', 'statusPorcelain', [], { replies: [ok('')] }),
    v('statusPorcelain with paths', 'statusPorcelain', [], {
      options: { paths: ['src', 'docs/a b.md'] },
      replies: [ok(' M src/x\n')],
    }),
    v('statusPorcelain keeps leading spaces and drops CR', 'statusPorcelain', [], {
      replies: [ok(' M a.txt\r\n\r\n')],
    }),
    v('statusPorcelain outside a repository', 'statusPorcelain', [], { replies: [NOT_A_REPO] }),
    dash('path', 'statusPorcelain', [], { paths: ['-x'] }),
    v('statusEntries', 'statusEntries', [], {
      replies: [ok(' M a.txt\x00?? b.txt\x00A  c d.txt\x00')],
    }),
    v('statusEntries with a rename', 'statusEntries', [], {
      replies: [ok('R  new.txt\x00old.txt\x00 M x\x00')],
    }),
    v('statusEntries ignored', 'statusEntries', [], {
      options: { ignored: true },
      replies: [ok('!! build/\x00')],
    }),
    v('statusEntries empty', 'statusEntries', [], { replies: [ok('')] }),
    v('statusEntries keeps a CR in a name', 'statusEntries', [], { replies: [ok(' M a\r\x00')] }),
    v('statusReport', 'statusReport', [], {
      replies: [
        ok(
          `# branch.oid ${A}\x00# branch.head main\x00# branch.upstream origin/main\x00# branch.ab +1 -0\x001 .M N... 100644 100644 100644 ${A} ${A} a.txt\x00? b.txt\x00`,
        ),
      ],
    }),
    v('statusReport with every option', 'statusReport', [], {
      options: {
        paths: ['src'],
        untrackedFiles: 'no',
        ignored: true,
        noRenames: true,
        ignoreSubmodules: 'dirty',
      },
      replies: [ok('# branch.oid (initial)\x00# branch.head main\x00')],
    }),
    v('statusReport untrackedFiles normal', 'statusReport', [], {
      options: { untrackedFiles: 'normal' },
      replies: [ok('')],
    }),
    v('statusReport with a rename', 'statusReport', [], {
      replies: [ok(`2 R. N... 100644 100644 100644 ${A} ${A} R100 new.txt\x00old.txt\x00`)],
    }),
    v('statusReport fails on a record it cannot read', 'statusReport', [], {
      replies: [ok(`1 .Z N... 100644 100644 100644 ${A} ${A} a.txt\x00`)],
    }),
    v('statusReport outside a repository', 'statusReport', [], { replies: [NOT_A_REPO] }),
    dash('path', 'statusReport', [], { paths: ['-x'] }),
    v('repoState clean', 'repoState', [], {
      replies: [
        ok(
          '/repo/.git/MERGE_HEAD\n/repo/.git/rebase-merge\n/repo/.git/rebase-apply\n/repo/.git/rebase-apply/applying\n/repo/.git/CHERRY_PICK_HEAD\n/repo/.git/REVERT_HEAD\n/repo/.git/BISECT_LOG\n',
        ),
        ok('refs/heads/main\n'),
      ],
    }),
    v('repoState detached', 'repoState', [], {
      replies: [
        ok(
          '/r/MERGE_HEAD\n/r/rebase-merge\n/r/rebase-apply\n/r/rebase-apply/applying\n/r/CHERRY_PICK_HEAD\n/r/REVERT_HEAD\n/r/BISECT_LOG\n',
        ),
        exit(128, 'fatal: ref HEAD is not a symbolic ref\n'),
      ],
    }),
    v('repoState outside a repository', 'repoState', [], { replies: [NOT_A_REPO] }),
    v('repoState with markers present', 'repoState', [], {
      fs: {
        dirs: ['.git/rebase-merge'],
        files: {
          '.git/rebase-apply/applying': '',
          '.git/MERGE_HEAD': `${A}\n`,
          '.git/CHERRY_PICK_HEAD': `${A}\n`,
          '.git/BISECT_LOG': '',
        },
      },
      replies: [
        ok(
          '<root>/.git/MERGE_HEAD\n<root>/.git/rebase-merge\n<root>/.git/rebase-apply\n<root>/.git/rebase-apply/applying\n<root>/.git/CHERRY_PICK_HEAD\n<root>/.git/REVERT_HEAD\n<root>/.git/BISECT_LOG\n',
        ),
        ok('refs/heads/main\n'),
      ],
      platforms: UNIX,
    }),
    v('hasStagedChanges false', 'hasStagedChanges', [], { replies: [ok()] }),
    v('hasStagedChanges true', 'hasStagedChanges', [], { replies: [exit(1)] }),
    v(
      'hasStagedChanges counting every submodule and intent-to-add entries',
      'hasStagedChanges',
      [],
      {
        options: { allSubmodules: true, intentToAdd: true },
        replies: [exit(1)],
      },
    ),
    v('hasStagedChanges outside a repository', 'hasStagedChanges', [], { replies: [NOT_A_REPO] }),
    v('isDirty', 'isDirty', [], { replies: [ok(' M a\n')] }),
    v('isDirty clean', 'isDirty', [], { replies: [ok('')] }),
    v('isDirty with paths', 'isDirty', [], { options: { paths: ['a'] }, replies: [ok('')] }),
    v('checkIgnore', 'checkIgnore', [['build/x', 'src/a.ts', 'node_modules']], {
      replies: [ok('node_modules\x00build/x\x00')],
    }),
    v('checkIgnore none ignored', 'checkIgnore', [['a']], { replies: [exit(1)] }),
    v('checkIgnore of no paths runs nothing', 'checkIgnore', [[]]),
    v('checkIgnore outside a repository', 'checkIgnore', [['a']], { replies: [NOT_A_REPO] }),
    v('checkIgnore a path with a NUL', 'checkIgnore', [['a\x00b']]),
    v('checkIgnoreVerbose', 'checkIgnoreVerbose', [['build/x', 'a.log']], {
      replies: [
        ok(
          '.gitignore\x003\x00build/\x00build/x\x00/home/u/.config/git/ignore\x001\x00*.log\x00a.log\x00',
        ),
      ],
    }),
    v('checkIgnoreVerbose none', 'checkIgnoreVerbose', [['a']], { replies: [exit(1)] }),
    v('checkIgnoreVerbose a negated pattern', 'checkIgnoreVerbose', [['keep.log']], {
      replies: [ok('.gitignore\x005\x00!keep.log\x00keep.log\x00')],
    }),
    v('checkIgnoreVerbose fails on a line that is no number', 'checkIgnoreVerbose', [['a']], {
      replies: [ok('.gitignore\x00x\x00a\x00a\x00')],
    }),
    v(
      'checkAttr',
      'checkAttr',
      [
        ['linguist-generated', 'diff'],
        ['a.min.js', 'b.txt'],
      ],
      {
        replies: [
          ok(
            'a.min.js\x00linguist-generated\x00set\x00a.min.js\x00diff\x00unspecified\x00b.txt\x00linguist-generated\x00unspecified\x00b.txt\x00diff\x00unset\x00',
          ),
        ],
      },
    ),
    v('checkAttr of no paths runs nothing', 'checkAttr', [['diff'], []]),
    v('checkAttr of no attributes runs nothing', 'checkAttr', [[], ['a']]),
    dash('attribute', 'checkAttr', [['-a'], ['x']]),
    v('lsFiles', 'lsFiles', [], { replies: [ok('a.txt\x00dir/b c.txt\x00')] }),
    v('lsFiles with every option', 'lsFiles', [], {
      options: {
        cached: true,
        others: true,
        excludeStandard: true,
        directory: true,
        paths: ['src'],
        withTree: 'HEAD',
      },
      replies: [ok('src/a\x00')],
    }),
    v('lsFiles none', 'lsFiles', [], { replies: [ok('')] }),
    v('lsFiles outside a repository', 'lsFiles', [], { replies: [NOT_A_REPO] }),
    dash('withTree', 'lsFiles', [], { withTree: '-x' }),
    dash('path', 'lsFiles', [], { paths: ['-x'] }),
    v('lsFilesTagged', 'lsFilesTagged', [], {
      replies: [ok('H a.txt\x00h assumed.txt\x00S skip.txt\x00')],
    }),
    v('submodules', 'submodules', [], {
      replies: [ok(`100644 ${A} 0\ta.txt\x00160000 ${B} 0\tlibs/sub\x00`)],
    }),
    v('submodules none', 'submodules', [], { replies: [ok(`100644 ${A} 0\ta.txt\x00`)] }),
    v('lsFilesUnmerged', 'lsFilesUnmerged', [], {
      replies: [ok(`100644 ${A} 1\tc.txt\x00100644 ${B} 2\tc.txt\x00100644 ${C} 3\tc.txt\x00`)],
    }),
    v('lsFilesUnmerged none', 'lsFilesUnmerged', [], { replies: [ok('')] }),
    v('add', 'add', [['a.txt', 'b c.txt']]),
    v('add all', 'add', [[]], { options: { all: true } }),
    v('add update', 'add', [['src']], { options: { update: true } }),
    v('add intent to add', 'add', [['new.txt']], { options: { intentToAdd: true } }),
    v('add fails', 'add', [['nope']], {
      replies: [exit(128, "fatal: pathspec 'nope' did not match any files\n")],
    }),
    dash('path', 'add', [['-f']]),
    v('add of no paths and no flag', 'add', [[]]),
    v('rmCached', 'rmCached', [['a.txt']]),
    v('rmCached with every option', 'rmCached', [['dir']], {
      options: { recursive: true, ignoreUnmatch: true, quiet: true },
    }),
    v('rmCached of no paths is refused', 'rmCached', [[]]),
    dash('path', 'rmCached', [['-r']]),
    v('restore', 'restore', [['a.txt']]),
    v('restore with every option', 'restore', [['a.txt', 'b']], {
      options: { source: 'HEAD~1', staged: true, worktree: true },
    }),
    v('restore staged only', 'restore', [['a']], { options: { staged: true } }),
    v('restore of no paths is refused', 'restore', [[]]),
    dash('source', 'restore', [['a']], { source: '-x' }),
    dash('path', 'restore', [['-x']]),
    v('checkoutIndex', 'checkoutIndex', [['a.txt']]),
    v('checkoutIndex all with a prefix', 'checkoutIndex', [null], {
      options: { all: true, prefix: 'out/', force: true },
    }),
    v('checkoutIndex of no paths and not all', 'checkoutIndex', [[]]),
    v('checkoutIndex all with paths is refused', 'checkoutIndex', [['a']], {
      options: { all: true },
    }),
    dash('prefix', 'checkoutIndex', [['a']], { prefix: '-x' }),
    v('clean', 'clean', []),
    v('clean directories and nested', 'clean', [], {
      options: { directories: true, nested: true },
    }),
    v('clean nested alone', 'clean', [], { options: { nested: true } }),
    v('resetHard', 'resetHard', ['HEAD~1']),
    v('resetHard to a bad revision', 'resetHard', ['nope'], { replies: [AMBIGUOUS] }),
    dash('rev', 'resetHard', ['--soft']),
    v('resetMerge', 'resetMerge', ['HEAD']),
    v('resetMerge refused over unstaged changes', 'resetMerge', ['HEAD'], {
      replies: [
        exit(
          128,
          "error: Entry 'a' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision 'HEAD'.\n",
        ),
      ],
    }),
    dash('rev', 'resetMerge', ['--soft']),
    v('checkoutSide ours', 'checkoutSide', ['ours', ['a.txt', 'b.txt']]),
    v('checkoutSide theirs', 'checkoutSide', ['theirs', ['a.txt']]),
    v('checkoutSide of no paths', 'checkoutSide', ['ours', []]),
    dash('path', 'checkoutSide', ['ours', ['-p']]),
    v('checkout', 'checkout', ['main']),
    v('checkout a new branch', 'checkout', ['origin/main'], {
      options: { branch: 'feature', noTrack: true },
    }),
    v('checkout reset branch with force', 'checkout', ['HEAD'], {
      options: { branch: 'feature', resetBranch: true, force: true },
    }),
    v('checkout a branch named like a folder', 'checkout', ['docs']),
    v('checkout something that is only a path fails', 'checkout', ['README.md'], {
      replies: [exit(1, "error: pathspec 'README.md' did not match any file(s) known to git\n")],
    }),
    dash('ref', 'checkout', ['-b']),
    dash('branch', 'checkout', ['main'], { branch: '-x' }),
  ],
}

sections['verb_config'] = {
  description: 'git config reads and writes, with a scope.',
  cases: [
    v('configGet', 'configGet', ['user.name'], { replies: [ok('Ada\n')] }),
    v('configGet keeps inner spaces and drops only the newline', 'configGet', ['user.name'], {
      replies: [ok('  Ada  \n')],
    }),
    v('configGet unset is null', 'configGet', ['no.such'], { replies: [exit(1)] }),
    v('configGet scope local', 'configGet', ['core.bare'], {
      options: { scope: 'local' },
      replies: [ok('false\n')],
    }),
    v('configGet scope global', 'configGet', ['user.email'], {
      options: { scope: 'global' },
      replies: [ok('a@b\n')],
    }),
    v('configGet scope system', 'configGet', ['x.y'], {
      options: { scope: 'system' },
      replies: [exit(1)],
    }),
    v('configGet of an invalid key fails', 'configGet', ['a.b'], {
      replies: [exit(2, 'error: key does not contain a section: ab\n')],
    }),
    v('configGet of a key without a dot is refused', 'configGet', ['nodot']),
    dash('key', 'configGet', ['-l']),
    v('configGetAll', 'configGetAll', ['remote.origin.fetch'], {
      replies: [ok('+refs/heads/*:refs/remotes/origin/*\x00+refs/tags/*:refs/tags/*\x00')],
    }),
    v('configGetAll unset', 'configGetAll', ['x.y'], { replies: [exit(1)] }),
    v('configGetAll keeps a value with a newline', 'configGetAll', ['x.y'], {
      replies: [ok('a\nb\x00')],
    }),
    v('configGetBool true', 'configGetBool', ['core.bare'], { replies: [ok('true\n')] }),
    v('configGetBool false', 'configGetBool', ['core.bare'], { replies: [ok('false\n')] }),
    v('configGetBool unset', 'configGetBool', ['core.bare'], { replies: [exit(1)] }),
    v('configGetBool scope', 'configGetBool', ['core.bare'], {
      options: { scope: 'global' },
      replies: [ok('true\n')],
    }),
    v('configGetBool unreadable', 'configGetBool', ['core.bare'], {
      replies: [exit(128, "fatal: bad boolean config value 'maybe' for 'core.bare'\n")],
    }),
    v('configGetRegexp', 'configGetRegexp', ['^remote\\.'], {
      replies: [
        ok(
          'remote.origin.url\nhttps://x\x00remote.origin.fetch\n+refs/heads/*:refs/remotes/origin/*\x00',
        ),
      ],
    }),
    v('configGetRegexp with a key that has no value', 'configGetRegexp', ['^x\\.'], {
      replies: [ok('x.flag\x00x.v\nval\nue\x00')],
    }),
    v('configGetRegexp nothing matches', 'configGetRegexp', ['^nope'], { replies: [exit(1)] }),
    v('configGetRegexp scope', 'configGetRegexp', ['.'], {
      options: { scope: 'local' },
      replies: [ok('')],
    }),
    dash('pattern', 'configGetRegexp', ['-x']),
    v('configSet', 'configSet', ['user.name', 'Ada Lovelace']),
    v('configSet scope global', 'configSet', ['user.name', 'Ada'], {
      options: { scope: 'global' },
    }),
    v('configSet a value that starts with -', 'configSet', ['x.y', '-v']),
    v('configSet fails', 'configSet', ['x.y', 'v'], {
      replies: [exit(255, 'error: could not lock config file .git/config: File exists\n')],
    }),
    dash('key', 'configSet', ['-x.y', 'v']),
    v('configAdd', 'configAdd', ['remote.origin.fetch', '+refs/pull/*:refs/pull/*']),
    v('configAdd scope', 'configAdd', ['x.y', 'v'], { options: { scope: 'system' } }),
    v('configUnsetAll', 'configUnsetAll', ['x.y']),
    v('configUnsetAll of an unset key is false', 'configUnsetAll', ['x.y'], { replies: [exit(5)] }),
    v('configUnsetAll scope', 'configUnsetAll', ['x.y'], { options: { scope: 'global' } }),
    v('configUnsetAll fails', 'configUnsetAll', ['x.y'], {
      replies: [exit(4, 'error: could not write config file\n')],
    }),
    v('configRemoveSection', 'configRemoveSection', ['remote.old']),
    v('configRemoveSection of a missing section is false', 'configRemoveSection', ['remote.old'], {
      replies: [exit(128, 'fatal: no such section: remote.old\n')],
    }),
    v('configRemoveSection fails otherwise', 'configRemoveSection', ['remote.old'], {
      replies: [NOT_A_REPO],
    }),
    dash('section', 'configRemoveSection', ['-x']),
  ],
}

sections['verb_history'] = {
  description:
    'Commits, diffs and logs: show, merge-base, log, diff, diff-tree, grep, rev-list, reflog and cherry. Every revision a command could read as a path ends with `--`.',
  cases: [
    v('showAtRev', 'showAtRev', ['HEAD', 'docs/a.md'], { replies: [ok('# A\n')] }),
    v('showAtRev keeps the content as it is', 'showAtRev', ['HEAD', 'a'], {
      replies: [ok('line\r\n\n')],
    }),
    v('showAtRev of a missing path is null', 'showAtRev', ['HEAD', 'nope'], {
      replies: [exit(128, "fatal: path 'nope' does not exist in 'HEAD'\n")],
    }),
    v('showAtRev of a bad revision is null', 'showAtRev', ['nope', 'a'], { replies: [BAD_REV] }),
    v('showAtRev outside a repository fails', 'showAtRev', ['HEAD', 'a'], {
      replies: [NOT_A_REPO],
    }),
    dash('rev', 'showAtRev', ['-p', 'a']),
    v('showAtRevChecked', 'showAtRevChecked', ['HEAD', 'a'], { replies: [ok('x\n')] }),
    v('showAtRevChecked of a missing path fails', 'showAtRevChecked', ['HEAD', 'nope'], {
      replies: [exit(128, "fatal: path 'nope' does not exist in 'HEAD'\n")],
    }),
    v('mergeBase', 'mergeBase', ['main', 'feature'], { replies: [ok(`${A}\n`)] }),
    v('mergeBase of unrelated histories is null', 'mergeBase', ['main', 'orphan'], {
      replies: [exit(1)],
    }),
    v('mergeBase exit 1 with an error line fails', 'mergeBase', ['main', 'nope'], {
      replies: [exit(1, 'error: Not a valid object name nope\n')],
    }),
    v('mergeBase exit 1 with a fatal line fails', 'mergeBase', ['main', 'x'], {
      replies: [exit(1, 'fatal: bad\n')],
    }),
    v('mergeBase exit 128 fails', 'mergeBase', ['main', 'nope'], {
      replies: [exit(128, 'fatal: Not a valid object name nope\n')],
    }),
    dash('rev', 'mergeBase', ['--all', 'x']),
    v('mergeBaseIndependent', 'mergeBaseIndependent', [['a', 'b', 'c']], {
      replies: [ok(`${A}\n${B}\n`)],
    }),
    v('mergeBaseIndependent of no revs is refused', 'mergeBaseIndependent', [[]]),
    dash('rev', 'mergeBaseIndependent', [['a', '-b']]),
    v('mergeBaseOctopus', 'mergeBaseOctopus', [['a', 'b', 'c']], { replies: [ok(`${A}\n`)] }),
    v('mergeBaseOctopus none is null', 'mergeBaseOctopus', [['a', 'b']], { replies: [exit(1)] }),
    v('mergeBaseOctopus of one rev', 'mergeBaseOctopus', [['a']], { replies: [ok(`${A}\n`)] }),
    v('mergeBaseOctopus of no revs is refused', 'mergeBaseOctopus', [[]]),
    v('logSubject', 'logSubject', ['HEAD'], { replies: [ok('Fix the thing\n')] }),
    v('logSubject of a bad revision is null', 'logSubject', ['nope'], { replies: [BAD_REV] }),
    v('logSubject of an empty history', 'logSubject', ['HEAD'], { replies: [ok('')] }),
    dash('rev', 'logSubject', ['-1']),
    v('diffNameOnly', 'diffNameOnly', [], { replies: [ok('a.txt\x00dir/b c\x00')] }),
    v('diffNameOnly with every option', 'diffNameOnly', [], {
      options: {
        cached: true,
        diffFilter: 'AM',
        renameThreshold: 60,
        rangeArgs: ['main', 'HEAD'],
        paths: ['src'],
      },
      replies: [ok('src/x\x00')],
    }),
    v('diffNameOnly noRenames', 'diffNameOnly', [], {
      options: { noRenames: true },
      replies: [ok('')],
    }),
    v('diffNameOnly a range without paths still ends with --', 'diffNameOnly', [], {
      options: { rangeArgs: ['main...HEAD'] },
      replies: [ok('a\x00')],
    }),
    v('diffNameOnly a range that names no revision fails', 'diffNameOnly', [], {
      options: { rangeArgs: ['nope'] },
      replies: [BAD_REV],
    }),
    dash('rangeArg', 'diffNameOnly', [], { rangeArgs: ['--output=x'] }),
    dash('path', 'diffNameOnly', [], { paths: ['-x'] }),
    dash('diffFilter', 'diffNameOnly', [], { diffFilter: '-x' }),
    v('diffNameOnly renameThreshold out of range is refused', 'diffNameOnly', [], {
      options: { renameThreshold: 101 },
    }),
    v('diffStat', 'diffStat', [], {
      replies: [ok(' a.txt | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n')],
    }),
    v('diffStat with a range and paths', 'diffStat', [], {
      options: { rangeArgs: ['HEAD~1', 'HEAD'], paths: ['a'] },
      replies: [ok('')],
    }),
    v('diffCheck clean', 'diffCheck', [], { replies: [ok('')] }),
    v('diffCheck with problems', 'diffCheck', [], {
      replies: [exit(2, '', 'a.txt:3: trailing whitespace.\n+x \n')],
    }),
    v('diffCheck with paths', 'diffCheck', [], { options: { paths: ['a'] }, replies: [ok('')] }),
    v('diffCheck fails', 'diffCheck', [], { replies: [NOT_A_REPO] }),
    v('diffNameStatus', 'diffNameStatus', [], {
      replies: [
        ok(
          'M\x00a.txt\x00A\x00b c.txt\x00R100\x00old\x00new\x00C075\x00orig\x00copy\x00D\x00gone\x00',
        ),
      ],
    }),
    v('diffNameStatus with every option', 'diffNameStatus', [], {
      options: {
        cached: true,
        range: 'main..HEAD',
        renameThreshold: 50,
        ignoreSubmodules: 'all',
        paths: ['src'],
      },
      replies: [ok('')],
    }),
    v('diffNameStatus noRenames', 'diffNameStatus', [], {
      options: { noRenames: true },
      replies: [ok('D\x00old\x00A\x00new\x00')],
    }),
    v('diffNameStatus type change and unmerged', 'diffNameStatus', [], {
      replies: [ok('T\x00link\x00U\x00c.txt\x00')],
    }),
    dash('range', 'diffNameStatus', [], { range: '-x' }),
    v('diffText', 'diffText', [], { replies: [ok('diff --git a/a b/a\n')] }),
    v('diffText of a rev with every option', 'diffText', ['HEAD~1'], {
      options: { binary: true, context: 0, findRenames: true, paths: ['a'] },
      replies: [ok('')],
    }),
    v('diffText staged', 'diffText', [], { options: { staged: true }, replies: [ok('')] }),
    dash('rev', 'diffText', ['-R']),
    v('diffAddedFile', 'diffAddedFile', ['new.txt'], {
      replies: [exit(1, '', 'diff --git a/new.txt b/new.txt\nnew file mode 100644\n')],
    }),
    v('diffAddedFile with context', 'diffAddedFile', ['new.txt'], {
      options: { context: 10 },
      replies: [exit(1, '', 'x')],
    }),
    v('diffAddedFile fails', 'diffAddedFile', ['missing'], {
      replies: [exit(128, "error: Could not access 'missing'\n")],
    }),
    dash('path', 'diffAddedFile', ['-x']),
    v('diffNoIndex same', 'diffNoIndex', ['a', 'b'], { replies: [ok('')] }),
    v('diffNoIndex different', 'diffNoIndex', ['a', 'b'], {
      replies: [exit(1, '', 'diff --git a/a b/b\n')],
    }),
    v('diffNoIndex with every option', 'diffNoIndex', ['dir1', 'dir2'], {
      options: { context: 1, binary: true, findRenames: true, numstat: true },
      replies: [exit(1, '', '1\t1\tx\n')],
    }),
    v('diffNoIndex stat', 'diffNoIndex', ['a', 'b'], {
      options: { stat: true },
      replies: [exit(1, '', ' a => b | 1 +\n')],
    }),
    v('diffNoIndex stat and numstat is refused', 'diffNoIndex', ['a', 'b'], {
      options: { stat: true, numstat: true },
    }),
    v('diffNoIndex fails on a path it cannot read', 'diffNoIndex', ['a', 'nope'], {
      replies: [exit(2, "error: Could not access 'nope'\n")],
    }),
    dash('path', 'diffNoIndex', ['-a', 'b']),
    v('log', 'log', [], { replies: [ok('commit x\n')] }),
    v('log with every option', 'log', [], {
      options: {
        rev: 'HEAD',
        format: '%H %s',
        maxCount: 5,
        noMerges: true,
        reverse: true,
        noRenames: true,
        nameStatus: true,
        relative: true,
        paths: ['src'],
      },
      replies: [ok('')],
    }),
    v('log a range with ref sets', 'log', [], {
      options: {
        range: 'main..feature',
        refSets: { branches: true, tags: 'v*' },
        notRefs: ['origin/main'],
        notRefSets: { remotes: true, glob: ['refs/pr/*'] },
      },
      replies: [ok('')],
    }),
    v('log numstat', 'log', [], {
      options: { rev: 'HEAD', numstat: true, maxCount: 1 },
      replies: [ok('')],
    }),
    v('log patch with context', 'log', [], {
      options: { rev: 'HEAD', patch: true, context: 1 },
      replies: [ok('diff')],
    }),
    v('log a branch named like a folder', 'log', [], {
      options: { rev: 'docs' },
      replies: [ok('')],
    }),
    v('log of a bad revision fails', 'log', [], { options: { rev: 'nope' }, replies: [BAD_REV] }),
    dash('rev', 'log', [], { rev: '--all' }),
    dash('notRef', 'log', [], { notRefs: ['-x'] }),
    v('log a maxCount of 0', 'log', [], { options: { maxCount: 0 }, replies: [ok('')] }),
    v('logLines', 'logLines', [], { options: { format: '%h' }, replies: [ok('abc\r\n\ndef\n')] }),
    v('logLines none', 'logLines', [], { replies: [ok('')] }),
    v('logOneline', 'logOneline', [], {
      options: { maxCount: 2 },
      replies: [ok('abc1234 First\ndef5678 Second\n')],
    }),
    ...(['format', 'nameStatus', 'numstat', 'patch', 'context', 'relative'] as const).map((k) =>
      v(`logOneline refuses ${k}`, 'logOneline', [], {
        options: { [k]: k === 'format' ? '%H' : k === 'context' ? 1 : true },
      }),
    ),
    v('logOneline with a range and paths', 'logOneline', [], {
      options: { range: 'a..b', paths: ['x'] },
      replies: [ok('')],
    }),
    v('revListCount', 'revListCount', [], {
      options: { range: 'main..HEAD' },
      replies: [ok('3\n')],
    }),
    v('revListCount rev with ref sets', 'revListCount', [], {
      options: { rev: 'HEAD', refSets: { branches: true }, notRefSets: { remotes: true } },
      replies: [ok('0\n')],
    }),
    v('revListCount only a ref set', 'revListCount', [], {
      options: { refSets: { tags: true } },
      replies: [ok('7\n')],
    }),
    v('revListCount with notRefs and paths', 'revListCount', [], {
      options: { rev: 'HEAD', notRefs: ['origin/main'], paths: ['src'] },
      replies: [ok('2\n')],
    }),
    v('revListCount with nothing to count is refused', 'revListCount', []),
    v('revListCount reads digits only', 'revListCount', [], {
      options: { rev: 'HEAD' },
      replies: [ok('1e3\n')],
    }),
    v('revListCount of empty output fails', 'revListCount', [], {
      options: { rev: 'HEAD' },
      replies: [ok('')],
    }),
    v('revListCount of a bad revision fails', 'revListCount', [], {
      options: { rev: 'nope' },
      replies: [BAD_REV],
    }),
    v('reflog', 'reflog', ['HEAD'], {
      replies: [
        ok(
          `${A}\x1fHEAD@{0}\x1fcommit: second\x00${B}\x1fHEAD@{1}\x1fcheckout: moving from a to b\x00`,
        ),
      ],
    }),
    v('reflog with maxCount', 'reflog', ['refs/heads/main'], {
      options: { maxCount: 1 },
      replies: [ok(`${A}\x1fmain@{0}\x1fbranch: Created from HEAD\x00`)],
    }),
    v('reflog with a maxCount of 0', 'reflog', ['HEAD'], { options: { maxCount: 0 } }),
    v('reflog default ref', 'reflog', [null], { replies: [ok('')] }),
    v('reflog of a ref with no log', 'reflog', ['refs/heads/x'], { replies: [ok('')] }),
    dash('ref', 'reflog', ['-n']),
    v('diffTree', 'diffTree', ['HEAD'], {
      replies: [ok('M\x00a.txt\x00R100\x00old\x00new\x00A\x00 spaced \x00')],
    }),
    v('diffTree with every option', 'diffTree', [A], {
      options: { root: true, noRenames: true, paths: ['src'] },
      replies: [ok('')],
    }),
    v('diffTree findRenames', 'diffTree', ['HEAD'], {
      options: { findRenames: true },
      replies: [ok('')],
    }),
    v('diffTree of a bad revision fails', 'diffTree', ['nope'], { replies: [BAD_REV] }),
    dash('rev', 'diffTree', ['-p']),
    v('diffTreeNumstat', 'diffTreeNumstat', ['HEAD'], {
      replies: [ok('1\t2\ta.txt\x00-\t-\tbin.png\x003\t0\ta\tb.txt\x00')],
    }),
    v('diffTreeNumstat leaves findRenames out', 'diffTreeNumstat', ['HEAD'], {
      options: { findRenames: true },
      replies: [ok('3\t0\tnew.txt\x000\t3\told.txt\x00')],
    }),
    v('diffTreeNumstat fails on a count that is not a number', 'diffTreeNumstat', ['HEAD'], {
      replies: [ok('x\t2\ta.txt\x00')],
    }),
    v('commitPaths', 'commitPaths', ['HEAD'], { replies: [ok('a.txt\x00 spaced \x00dir/b\x00')] }),
    v('commitPaths none', 'commitPaths', ['HEAD'], { replies: [ok('')] }),
    dash('rev', 'commitPaths', ['-x']),
    v('grep', 'grep', ['TODO'], { replies: [ok('a.ts:TODO one\nb.ts:TODO two\n')] }),
    v('grep no match', 'grep', ['nope'], { replies: [exit(1)] }),
    v('grep with every option', 'grep', ['fo+'], {
      options: {
        extendedRegexp: true,
        lineNumber: true,
        noColor: true,
        rev: 'HEAD',
        paths: ['src'],
      },
      replies: [ok('HEAD:src/a.ts:3:foo\n')],
    }),
    v('grep a pattern that starts with -', 'grep', ['-x'], { replies: [exit(1)] }),
    v('grep fails', 'grep', ['x'], { replies: [exit(128, 'fatal: bad\n')] }),
    dash('rev', 'grep', ['x'], { rev: '-x' }),
    v('isAncestor true', 'isAncestor', ['a', 'b'], { replies: [ok()] }),
    v('isAncestor false', 'isAncestor', ['a', 'b'], { replies: [exit(1)] }),
    v('isAncestor fails', 'isAncestor', ['a', 'nope'], {
      replies: [exit(128, 'fatal: Not a valid commit name nope\n')],
    }),
    dash('rev', 'isAncestor', ['-a', 'b']),
    v('aheadBehind', 'aheadBehind', ['main', 'feature'], { replies: [ok('2\t5\n')] }),
    v('aheadBehind unreadable fails', 'aheadBehind', ['main', 'feature'], { replies: [ok('x\n')] }),
    dash('rev', 'aheadBehind', ['main', '-x']),
    v('cherry', 'cherry', ['main'], { replies: [ok(`+ ${A}\n- ${B}\n`)] }),
    v('cherry with a head', 'cherry', ['main', 'feature'], { replies: [ok('')] }),
    v('cherry fails on a line it cannot read', 'cherry', ['main'], {
      replies: [ok(`? ${A}\n+ ${B}\r\n`)],
    }),
    dash('upstream', 'cherry', ['-v']),
    v('shortSha', 'shortSha', ['HEAD'], { replies: [ok('abc1234\n')] }),
    v('shortSha with a length', 'shortSha', ['HEAD'], {
      options: { length: 12 },
      replies: [ok('abc123456789\n')],
    }),
    v('shortSha missing', 'shortSha', ['nope'], { replies: [exit(1)] }),
    v('shortSha a length below 4 is refused', 'shortSha', ['HEAD'], { options: { length: 3 } }),
    dash('rev', 'shortSha', ['-x']),
  ],
}

sections['verb_objects'] = {
  description:
    'Objects, trees and ref plumbing: for-each-ref, ls-tree, commit-tree, read-tree, write-tree, hash-object, mktree, update-ref, merge-tree, cat-file.',
  cases: [
    v('forEachRef', 'forEachRef', ['refs/heads'], {
      replies: [ok(`${A}\trefs/heads/main\n${B}\trefs/heads/x\n`)],
    }),
    v(
      'forEachRef several patterns with every option',
      'forEachRef',
      [['refs/heads', 'refs/tags']],
      {
        options: { format: '%(refname:short)', sort: '-committerdate', count: 3, contains: 'HEAD' },
        replies: [ok('main\nv1\n')],
      },
    ),
    v('forEachRef none', 'forEachRef', ['refs/nope'], { replies: [ok('')] }),
    // git reads `--count=0` as no limit.
    v('forEachRef a count of 0 is refused', 'forEachRef', ['refs/heads'], {
      options: { count: 0 },
    }),
    v('forEachRef with CRLF', 'forEachRef', ['refs/heads'], { replies: [ok('a\r\nb\r\n')] }),
    dash('pattern', 'forEachRef', ['--sort=x']),
    dash('contains', 'forEachRef', ['refs'], { contains: '-x' }),
    v('refs', 'refs', ['refs/remotes/origin'], {
      replies: [ok(`${A}\trefs/remotes/origin/main\n${B}\trefs/remotes/origin/HEAD\n`)],
    }),
    v('refs several patterns', 'refs', [['refs/heads', 'refs/tags']], { replies: [ok('')] }),
    v('lsTree', 'lsTree', ['HEAD'], {
      replies: [
        ok(`100644 blob ${A}\ta.txt\x00040000 tree ${B}\tdir\x00160000 commit ${C}\tsub\x00`),
      ],
    }),
    v('lsTree long and recursive with paths', 'lsTree', ['HEAD'], {
      options: { recursive: true, long: true, paths: ['dir'] },
      replies: [
        ok(
          `100644 blob ${A}      12\tdir/a\x00100755 blob ${B}       0\tdir/run\x00160000 commit ${C}       -\tdir/sub\x00`,
        ),
      ],
    }),
    v('lsTree a name with spaces and tabs', 'lsTree', ['HEAD'], {
      replies: [ok(`100644 blob ${A}\ta b\tc\x00`)],
    }),
    v('lsTree of a bad revision fails', 'lsTree', ['nope'], {
      replies: [exit(128, 'fatal: Not a valid object name nope\n')],
    }),
    dash('rev', 'lsTree', ['-r']),
    v('commitTree', 'commitTree', [B, { message: 'Subject\n\nBody', parents: [A] }], {
      replies: [ok(`${C}\n`)],
    }),
    v('commitTree with no parents', 'commitTree', [B, { message: 'root' }], {
      replies: [ok(`${C}\n`)],
    }),
    v('commitTree with two parents', 'commitTree', [B, { message: 'merge', parents: [A, D] }], {
      replies: [ok(`${C}\n`)],
    }),
    dash('tree', 'commitTree', ['-p', { message: 'x' }]),
    dash('parent', 'commitTree', [B, { message: 'x', parents: ['-x'] }]),
    v('readTree', 'readTree', ['HEAD']),
    v('readTree into another index', 'readTree', ['HEAD'], {
      options: { env: { GIT_INDEX_FILE: '/tmp/idx' } },
    }),
    dash('rev', 'readTree', ['-m']),
    v('writeTree', 'writeTree', [], { replies: [ok(`${B}\n`)] }),
    v('writeTree fails', 'writeTree', [], {
      replies: [exit(128, 'error: invalid object\nfatal: git-write-tree: error building trees\n')],
    }),
    v('hashObject', 'hashObject', ['hello\n'], { replies: [ok(`${A}\n`)] }),
    v('hashObject write a tree', 'hashObject', ['content'], {
      options: { write: true, type: 'tree' },
      replies: [ok(`${A}\n`)],
    }),
    v('hashObjectFile', 'hashObjectFile', ['a.txt'], { replies: [ok(`${A}\n`)] }),
    v('hashObjectFile with every option', 'hashObjectFile', ['dir/a b.bin'], {
      options: { write: true, type: 'blob', noFilters: true },
      replies: [ok(`${A}\n`)],
    }),
    v('hashObjectFile of a path that starts with -', 'hashObjectFile', ['-x'], {
      replies: [ok(`${A}\n`)],
    }),
    v(
      'mktree',
      'mktree',
      [
        [
          { mode: '100644', type: 'blob', sha: A, path: 'a.txt' },
          { mode: '040000', sha: B, path: 'dir' },
          { mode: '160000', sha: C, path: 'sub' },
        ],
      ],
      { replies: [ok(`${D}\n`)] },
    ),
    v('mktree empty', 'mktree', [[]], { replies: [ok(`${D}\n`)] }),
    v('mktree refuses a path with a slash', 'mktree', [
      [{ mode: '100644', type: 'blob', sha: A, path: 'a/b' }],
    ]),
    v('mktree refuses a path with a NUL', 'mktree', [
      [{ mode: '100644', type: 'blob', sha: A, path: 'a\x00b' }],
    ]),
    v('mktree refuses an empty path', 'mktree', [
      [{ mode: '100644', type: 'blob', sha: A, path: '' }],
    ]),
    v('updateRef', 'updateRef', ['refs/heads/x', B, { oldSha: A }]),
    v('updateRef create only', 'updateRef', [
      'refs/heads/x',
      B,
      { oldSha: null, reason: 'make x' },
    ]),
    v('updateRef in a SHA-256 repository', 'updateRef', ['refs/heads/x', S256, { oldSha: S256 }]),
    v('updateRef stale', 'updateRef', ['refs/heads/x', B, { oldSha: A }], {
      replies: [
        exit(
          128,
          `fatal: update_ref failed for ref 'refs/heads/x': cannot lock ref 'refs/heads/x': is at ${C} but expected ${A}\n`,
        ),
      ],
    }),
    v('updateRef refuses an old sha that is not a full sha', 'updateRef', [
      'refs/heads/x',
      B,
      { oldSha: 'HEAD' },
    ]),
    dash('ref', 'updateRef', ['-d', B, { oldSha: A }]),
    v('deleteRef', 'deleteRef', ['refs/heads/x', { expected: A }]),
    v('deleteRef refuses an expected value that is not a full sha', 'deleteRef', [
      'refs/heads/x',
      { expected: 'main' },
    ]),
    v('mergeTree clean', 'mergeTree', ['main', 'feature'], { replies: [ok(`${A}\x00`)] }),
    v('mergeTree with a merge base', 'mergeTree', ['main', 'feature'], {
      options: { mergeBase: B },
      replies: [ok(`${A}\x00`)],
    }),
    v('mergeTree conflict', 'mergeTree', ['main', 'feature'], {
      replies: [
        exit(
          1,
          '',
          `${A}\x00a.txt\x00\x001\x00a.txt\x00Auto-merging\x00Auto-merging a.txt\n\x001\x00a.txt\x00CONFLICT (contents)\x00CONFLICT (content): Merge conflict in a.txt\n\x00`,
        ),
      ],
    }),
    v('mergeTree conflict in two files', 'mergeTree', ['main', 'feature'], {
      replies: [
        exit(
          1,
          '',
          `${A}\x00a.txt\x00b c.txt\x00\x001\x00a.txt\x00CONFLICT (contents)\x00CONFLICT (content): Merge conflict in a.txt\n\x00`,
        ),
      ],
    }),
    v('mergeTree on git 2.37 is unsupported', 'mergeTree', ['main', 'feature'], {
      client: { gitVersion: '2.37.0' },
    }),
    v('mergeTree with a merge base on git 2.39 is unsupported', 'mergeTree', ['main', 'feature'], {
      options: { mergeBase: B },
      client: { gitVersion: '2.39.0' },
    }),
    v('mergeTree probes an unpinned git', 'mergeTree', ['main', 'feature'], {
      client: { gitVersion: null },
      replies: [ok('git version 2.45.0\n'), ok(`${A}\x00`)],
    }),
    v('mergeTree fails', 'mergeTree', ['main', 'nope'], {
      replies: [exit(128, "fatal: couldn't parse 'nope'\n")],
    }),
    dash('rev', 'mergeTree', ['--x', 'b']),
    v('objectFormat sha1', 'objectFormat', [], { replies: [ok('sha1\n')] }),
    v('objectFormat sha256', 'objectFormat', [], { replies: [ok('sha256\n')] }),
    v('objectFormat unknown fails', 'objectFormat', [], { replies: [ok('sha3\n')] }),
    v('fileBytesAt', 'fileBytesAt', ['HEAD', 'a.txt'], { replies: [ok('blob\n')] }),
    v('fileBytesAt missing is null', 'fileBytesAt', ['HEAD', 'nope'], {
      replies: [exit(128, "fatal: path 'nope' does not exist in 'HEAD'\n")],
    }),
    v('fileBytesAt outside a repository fails', 'fileBytesAt', ['HEAD', 'a'], {
      replies: [NOT_A_REPO],
    }),
    dash('rev', 'fileBytesAt', ['-x', 'a']),
    v('catFileBatch', 'catFileBatch', [['HEAD:a.txt', 'HEAD:bin', 'HEAD:dir', 'HEAD:nope']], {
      replies: [
        ok(`${A} blob 6\n${B} blob 4\n${C} tree 30\nHEAD:nope missing\n`),
        ok(`${A} blob 6\nhello\n\n${B} blob 4\n\x00\x01\x02\x03\n`),
      ],
    }),
    v('catFileBatch of a submodule, as git 2.51 answers', 'catFileBatch', [['HEAD:lib']], {
      replies: [ok(`${A} submodule\n`)],
    }),
    v('catFileBatch over maxBytes', 'catFileBatch', [['HEAD:big']], {
      options: { maxBytes: 3 },
      replies: [ok(`${A} blob 10\n`)],
    }),
    v('catFileBatch of no names runs nothing', 'catFileBatch', [[]]),
    v('catFileBatch refuses a name with a newline', 'catFileBatch', [['a\nb']]),
    v('catFileBatch fails', 'catFileBatch', [['HEAD:a']], { replies: [NOT_A_REPO] }),
    v('catFileBatchChunks', 'catFileBatchChunks', [['HEAD:a', 'HEAD:b']], {
      options: { chunkBytes: 1 },
      replies: [
        ok(`${A} blob 2\n${B} blob 2\n`),
        ok(`${A} blob 2\nx\n\n`),
        ok(`${B} blob 2\ny\n\n`),
      ],
    }),
  ],
}

sections['verb_remotes'] = {
  description:
    'Remotes and transport: remote listing and URLs, ls-remote, fetch, pull, init, clone, push, and the composed upstream and cache-clone operations.',
  cases: [
    v('remotes', 'remotes', [], { replies: [ok('origin\nupstream\n')] }),
    v('remotes none', 'remotes', [], { replies: [ok('')] }),
    v('remotesWithUrls', 'remotesWithUrls', [], {
      replies: [
        ok(
          'origin\thttps://a (fetch)\norigin\tgit@b:x/y (push)\nup\t/srv/up.git (fetch)\nup\t/srv/up.git (push)\n',
        ),
      ],
    }),
    v('remotesWithUrls several push URLs', 'remotesWithUrls', [], {
      replies: [ok('o\tu1 (fetch)\no\tp1 (push)\no\tp2 (push)\n')],
    }),
    v('remotesWithUrls a URL with spaces', 'remotesWithUrls', [], {
      replies: [ok('o\t/srv/my repo (fetch)\no\t/srv/my repo (push)\n')],
    }),
    v('remotesWithUrls a remote with no URL', 'remotesWithUrls', [], {
      replies: [ok('a\tu (fetch)\na\tu (push)\nnourl\t\nz\tv (fetch)\nz\tv (push)\n')],
    }),
    v('remotesWithUrls a remote with only a pushurl', 'remotesWithUrls', [], {
      replies: [ok('nourl\t\nponly\t\nponly\t/x/push (push)\n')],
    }),
    v('remotesWithUrls a URL set twice is fetched from the first only', 'remotesWithUrls', [], {
      replies: [ok('m\tone (fetch)\nm\tone (push)\nm\ttwo (push)\n')],
    }),
    v('remotesWithUrls none', 'remotesWithUrls', [], { replies: [ok('')] }),
    v('remoteGetUrl', 'remoteGetUrl', ['origin'], {
      replies: [ok('https://github.com/acme/widgets.git\n')],
    }),
    v('remoteGetUrl push', 'remoteGetUrl', ['origin'], {
      options: { push: true },
      replies: [ok('git@github.com:acme/widgets.git\n')],
    }),
    v('remoteGetUrl of no such remote is null', 'remoteGetUrl', ['upstream'], {
      replies: [NO_REMOTE],
    }),
    v('remoteGetUrl outside a repository fails', 'remoteGetUrl', ['origin'], {
      replies: [NOT_A_REPO],
    }),
    dash('remote', 'remoteGetUrl', ['--all']),
    v('remoteGetUrls', 'remoteGetUrls', ['origin'], { replies: [ok('u1\nu2\n')] }),
    v('remoteGetUrls push', 'remoteGetUrls', ['origin'], {
      options: { push: true },
      replies: [ok('u1\n')],
    }),
    v('remoteGetUrls of no such remote', 'remoteGetUrls', ['x'], { replies: [NO_REMOTE] }),
    v('remoteHead', 'remoteHead', ['origin'], {
      replies: [ok(`ref: refs/heads/main\tHEAD\n${A}\tHEAD\n`)],
    }),
    v('remoteHead with no symref', 'remoteHead', ['origin'], { replies: [ok(`${A}\tHEAD\n`)] }),
    v('remoteHead unreachable', 'remoteHead', ['origin'], { replies: [UNREACHABLE] }),
    dash('remote', 'remoteHead', ['--x']),
    v('remoteOwnerRepo', 'remoteOwnerRepo', [], {
      replies: [ok('git@github.com:acme/widgets.git\n')],
    }),
    v('remoteOwnerRepo named', 'remoteOwnerRepo', ['upstream'], {
      replies: [ok('https://git.example.com:8443/acme/widgets\n')],
    }),
    v('remoteOwnerRepo of a local path is null', 'remoteOwnerRepo', [], {
      replies: [ok('/srv/git/widgets.git\n')],
    }),
    v('remoteOwnerRepo of no such remote is null', 'remoteOwnerRepo', ['upstream'], {
      replies: [NO_REMOTE],
    }),
    v('lsRemote', 'lsRemote', ['origin'], {
      replies: [
        ok(`${A}\tHEAD\n${A}\trefs/heads/main\n${B}\trefs/tags/v1\n${C}\trefs/tags/v1^{}\n`),
      ],
    }),
    v('lsRemote a pattern with heads and tags', 'lsRemote', ['origin', 'main'], {
      options: { heads: true, tags: true },
      replies: [ok('')],
    }),
    v('lsRemote unreachable', 'lsRemote', ['origin'], { replies: [UNREACHABLE] }),
    v('lsRemote not authenticated', 'lsRemote', ['origin'], { replies: [AUTH] }),
    v('lsRemote a URL', 'lsRemote', ['https://github.com/acme/widgets.git'], { replies: [ok('')] }),
    dash('remote', 'lsRemote', ['--upload-pack=x']),
    dash('pattern', 'lsRemote', ['origin', '-x']),
    v('fetch', 'fetch', ['origin']),
    v('fetch a refspec with every option', 'fetch', ['origin', 'main'], {
      options: {
        prune: true,
        refmap: '',
        quiet: true,
        noWriteFetchHead: true,
        depth: 1,
        noTags: true,
      },
    }),
    v('fetch several refspecs', 'fetch', ['origin', ['main', 'refs/tags/v1:refs/tags/v1']]),
    v('fetch no prune', 'fetch', ['origin'], { options: { prune: false } }),
    v('fetch a depth of 0 is refused', 'fetch', ['origin'], { options: { depth: 0 } }),
    v('fetch an empty refspec list', 'fetch', ['origin', []]),
    v('fetch unreachable', 'fetch', ['origin'], { replies: [UNREACHABLE] }),
    v('fetch with call env', 'fetch', ['origin'], {
      options: { env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 60000 },
    }),
    dash('remote', 'fetch', ['--all']),
    dash('refspec', 'fetch', ['origin', '-x']),
    v('fetchMany', 'fetchMany', [['origin', 'upstream']]),
    v('fetchMany with every option', 'fetchMany', [['a', 'b']], {
      options: { jobs: 4, prune: true, quiet: true, noWriteFetchHead: true, noTags: true },
    }),
    v('fetchMany of no remotes is refused', 'fetchMany', [[]]),
    v('fetchMany jobs 0 is refused', 'fetchMany', [['a']], { options: { jobs: 0 } }),
    dash('remote', 'fetchMany', [['a', '-b']]),
    v('pull', 'pull', []),
    v('pull a remote and refspec with every option', 'pull', ['origin', 'main'], {
      options: { ffOnly: true, rebase: true, autostash: true, quiet: true },
    }),
    v('pull no ff', 'pull', ['origin'], { options: { noFf: true, rebase: false } }),
    v('pull several refspecs', 'pull', ['origin', ['a', 'b']]),
    v('pull a refspec without a remote is refused', 'pull', [null, 'main']),
    v('pull ffOnly with noFf', 'pull', [], { options: { ffOnly: true, noFf: true } }),
    dash('remote', 'pull', ['-x']),
    v('init', 'init', []),
    v('init a path with every option', 'init', ['new repo'], {
      options: { bare: true, initialBranch: 'main', quiet: true },
    }),
    dash('path', 'init', ['-x']),
    dash('initialBranch', 'init', [null], { initialBranch: '-x' }),
    v('clone', 'clone', ['https://github.com/acme/widgets.git']),
    v('clone to a dest with every option', 'clone', ['https://github.com/acme/widgets.git', 'w'], {
      options: {
        depth: 1,
        branch: 'main',
        singleBranch: true,
        noTags: true,
        quiet: true,
        noCheckout: true,
      },
    }),
    v('clone bare', 'clone', ['/srv/a.git', 'b.git'], { options: { bare: true } }),
    v('clone mirror', 'clone', ['/srv/a.git', 'b.git'], { options: { mirror: true } }),
    v('clone not found', 'clone', ['https://git.example.com/a/b.git'], {
      replies: [
        exit(
          128,
          "fatal: unable to access 'https://git.example.com/a/b.git/': The requested URL returned error: 404\n",
        ),
      ],
    }),
    v('clone depth 0 is refused', 'clone', ['u'], { options: { depth: 0 } }),
    dash('url', 'clone', ['--upload-pack=x']),
    dash('dest', 'clone', ['u', '-d']),
    dash('branch', 'clone', ['u'], { branch: '-b' }),
    v('push', 'push', ['origin', 'HEAD:refs/heads/main'], {
      replies: [
        ok(`To /srv/r.git\n \t${A}:refs/heads/main\t${'a'.repeat(7)}..${'b'.repeat(7)}\nDone\n`),
      ],
    }),
    v(
      'push several refspecs atomically',
      'push',
      ['origin', ['a:refs/heads/a', 'b:refs/heads/b']],
      {
        options: { atomic: true },
        replies: [
          ok('To x\n*\ta:refs/heads/a\t[new branch]\n=\tb:refs/heads/b\t[up to date]\nDone\n'),
        ],
      },
    ),
    v('push delete', 'push', ['origin', 'refs/heads/old'], {
      options: { delete: true },
      replies: [ok('To x\n-\t:refs/heads/old\t[deleted]\nDone\n')],
    }),
    v('push an unpinned lease', 'push', ['origin', 'HEAD:refs/heads/x'], {
      options: { forceWithLease: true },
      replies: [ok('To x\n+\tHEAD:refs/heads/x\taaa...bbb (forced update)\nDone\n')],
    }),
    v('push a pinned lease', 'push', ['origin', 'HEAD:refs/heads/x'], {
      options: { forceWithLease: { ref: 'refs/heads/x', expect: A } },
      replies: [
        exit(
          1,
          'error: failed to push some refs\n',
          'To x\n!\tHEAD:refs/heads/x\t[rejected] (stale info)\nDone\n',
        ),
      ],
    }),
    v('push leases', 'push', ['origin', ['a:refs/heads/a', 'b:refs/heads/b']], {
      options: {
        forceWithLease: [
          { ref: 'refs/heads/a', expect: A },
          { ref: 'refs/heads/b', expect: null },
        ],
      },
      replies: [ok('')],
    }),
    v('push an empty lease list is refused', 'push', ['origin', 'x'], {
      options: { forceWithLease: [] },
    }),
    v('push a lease with an empty ref is refused', 'push', ['origin', 'x'], {
      options: { forceWithLease: { ref: '', expect: null } },
    }),
    v('push an empty refspec list is refused', 'push', ['origin', []]),
    v('push hook declined', 'push', ['origin', 'HEAD:refs/heads/main'], {
      replies: [
        exit(
          1,
          'remote: nope\nerror: failed to push some refs\n',
          'To x\n!\tHEAD:refs/heads/main\t[remote rejected] (pre-receive hook declined)\nDone\n',
        ),
      ],
    }),
    v('push unreachable', 'push', ['origin', 'x'], { replies: [UNREACHABLE] }),
    v('push a failure with no ref lines', 'push', ['origin', 'x'], {
      replies: [
        exit(
          1,
          "error: src refspec x does not match any\nerror: failed to push some refs to 'origin'\n",
        ),
      ],
    }),
    dash('remote', 'push', ['--mirror', 'x']),
    dash('refspec', 'push', ['origin', '-f']),
    v('remoteAdd', 'remoteAdd', ['upstream', 'https://github.com/up/w.git']),
    v('remoteAdd an existing remote fails', 'remoteAdd', ['origin', 'u'], {
      replies: [exit(3, 'error: remote origin already exists.\n')],
    }),
    dash('name', 'remoteAdd', ['-f', 'u']),
    dash('url', 'remoteAdd', ['up', '--mirror']),
    v('remoteSetHead branch', 'remoteSetHead', ['origin', { branch: 'main' }]),
    v('remoteSetHead auto', 'remoteSetHead', ['origin', { auto: true }]),
    v('remoteSetHead delete', 'remoteSetHead', ['origin', { delete: true }]),
    dash('branch', 'remoteSetHead', ['origin', { branch: '-x' }]),
    v('remoteSetBranches', 'remoteSetBranches', ['origin', ['main', 'dev']]),
    v('remoteSetBranches add', 'remoteSetBranches', ['origin', ['feature/*']], {
      options: { add: true },
    }),
    v('remoteSetBranches of no branches is refused', 'remoteSetBranches', ['origin', []]),
    dash('branch', 'remoteSetBranches', ['origin', ['-x']]),
    v('upstreamOfHead', 'upstreamOfHead', [], {
      replies: [ok('main\n'), ok('origin\n'), ok('refs/heads/main\n')],
    }),
    v('upstreamOfHead detached is null', 'upstreamOfHead', [], { replies: [ok('\n')] }),
    v('upstreamOfHead with no remote is null', 'upstreamOfHead', [], {
      replies: [ok('main\n'), exit(1), exit(1)],
    }),
    v('upstreamOfHead with no merge is null', 'upstreamOfHead', [], {
      replies: [ok('main\n'), ok('origin\n'), exit(1)],
    }),
    v('pushUpstream', 'pushUpstream', [], {
      replies: [
        ok('main\n'),
        ok('origin\n'),
        ok('refs/heads/main\n'),
        ok('To x\n=\tHEAD:refs/heads/main\t[up to date]\nDone\n'),
      ],
    }),
    v('pushUpstream with a lease and call env', 'pushUpstream', [], {
      options: { forceWithLease: true, env: { A_VAR: '1' } },
      replies: [ok('main\n'), ok('origin\n'), ok('refs/heads/main\n'), ok('')],
    }),
    v('pushUpstream with no upstream is null', 'pushUpstream', [], {
      replies: [ok('main\n'), exit(1), exit(1)],
    }),
    v('pushUpstream fails', 'pushUpstream', [], {
      replies: [ok('main\n'), ok('origin\n'), ok('refs/heads/main\n'), AUTH],
    }),
    v('cloneAtRef', 'cloneAtRef', ['https://h/a.git', 'dest', 'main']),
    v('cloneAtRef with no ref', 'cloneAtRef', ['https://h/a.git', 'dest', null]),
    v(
      'cloneAtRef of a sha falls back to a full clone',
      'cloneAtRef',
      ['https://h/a.git', 'dest', A],
      {
        replies: [
          exit(
            128,
            `warning: Could not find remote branch ${A} to clone.\nfatal: Remote branch ${A} not found in upstream origin\n`,
          ),
        ],
        platforms: UNIX,
      },
    ),
    v(
      'cloneAtRef a failure other than a missing branch',
      'cloneAtRef',
      ['https://h/a.git', 'dest', 'main'],
      { replies: [UNREACHABLE] },
    ),
    v(
      'cloneAtRef on a bound client clones and checks out without the binding',
      'cloneAtRef',
      ['https://h/a.git', 'dest', A],
      {
        client: { gitDir: '/srv/repo.git', workTree: '/srv/tree' },
        replies: [
          exit(
            128,
            `warning: Could not find remote branch ${A} to clone.\nfatal: Remote branch ${A} not found in upstream origin\n`,
          ),
        ],
        platforms: UNIX,
      },
    ),
    v('cloneAtRef refuses a ref that starts with -', 'cloneAtRef', [
      'https://h/a.git',
      'dest',
      '-x',
    ]),
    v('refreshToRef', 'refreshToRef', ['main']),
    v('refreshToRef default HEAD', 'refreshToRef', [null]),
    v('refreshToRef of a sha falls back to a full fetch', 'refreshToRef', [A], {
      replies: [exit(128, `fatal: couldn't find remote ref ${A}\n`)],
    }),
    v('refreshToRef unreachable', 'refreshToRef', ['main'], { replies: [UNREACHABLE] }),
    v(
      'cachedCheckout clones when there is no cache',
      'cachedCheckout',
      ['https://h/a.git', 'cache/a', 'main'],
      { fs: { dirs: ['cache'] }, replies: [ok(), ok(`${A}\n`)], platforms: UNIX },
    ),
    v('cachedCheckout refreshes a cache', 'cachedCheckout', ['https://h/a.git', 'cache/a', 'v1'], {
      fs: { dirs: ['cache/a/.git'] },
      replies: [ok(), ok(), ok(`${B}\n`)],
      platforms: UNIX,
    }),
    v(
      'cachedCheckout on a bound client works without the binding',
      'cachedCheckout',
      ['https://h/a.git', 'cache/a', 'v1'],
      {
        client: { gitDir: '/srv/repo.git', workTree: '/srv/tree' },
        fs: { dirs: ['cache/a/.git'] },
        replies: [ok(), ok(), ok(`${B}\n`)],
        platforms: UNIX,
      },
    ),
    v('cachedCheckout with no ref', 'cachedCheckout', ['https://h/a.git', 'cache/a', null], {
      fs: { dirs: ['cache'] },
      replies: [ok(), ok(`${A}\n`)],
      platforms: UNIX,
    }),
    v(
      'cachedCheckout with no HEAD commit fails',
      'cachedCheckout',
      ['https://h/a.git', 'cache/a', 'main'],
      { fs: { dirs: ['cache'] }, replies: [ok(), exit(1)], platforms: UNIX },
    ),
  ],
}

sections['verb_submodules'] = {
  description: 'Submodule update and sync.',
  cases: [
    v('submoduleUpdate', 'submoduleUpdate', []),
    v('submoduleUpdate fails', 'submoduleUpdate', [], {
      replies: [exit(1, "fatal: clone of 'u' into submodule path 'x' failed\n")],
    }),
    v('submoduleSync', 'submoduleSync', []),
    v('submoduleSync with every option', 'submoduleSync', [], {
      options: { recursive: true, quiet: true, paths: ['libs/a', 'libs/b'] },
    }),
    dash('path', 'submoduleSync', [], { paths: ['-x'] }),
  ],
}

const WT_Z = `worktree /repo\x00HEAD ${A}\x00branch refs/heads/main\x00\x00worktree /repo/wt/feature\x00HEAD ${B}\x00branch refs/heads/feature\x00locked because\nreasons\x00\x00worktree /repo/wt/det\x00HEAD ${C}\x00detached\x00prunable gitdir file points to non-existent location\x00\x00`

sections['verb_worktrees'] = {
  description:
    'Worktree listing and changes, and the composed create, health check and discard. The composed ones read the file system under a scratch folder, `<root>`, so they are unix-only.',
  cases: [
    v('worktrees', 'worktrees', [], { replies: [ok(WT_Z)], platforms: UNIX }),
    v('worktrees of a bare repository', 'worktrees', [], {
      replies: [
        ok(
          `worktree /srv/r.git\x00bare\x00\x00worktree /srv/wt\x00HEAD ${A}\x00branch refs/heads/x\x00locked\x00\x00`,
        ),
      ],
      platforms: UNIX,
    }),
    v('worktrees on git 2.35 reads the newline form', 'worktrees', [], {
      client: { gitVersion: '2.35.0' },
      replies: [
        ok(
          `worktree /repo\nHEAD ${A}\nbranch refs/heads/main\n\nworktree /repo/wt\nHEAD ${B}\ndetached\nlocked "with \\"quotes\\""\n\n`,
        ),
      ],
      platforms: UNIX,
    }),
    v('worktrees probes an unpinned git', 'worktrees', [], {
      client: { gitVersion: null },
      replies: [
        ok('git version 2.36.0\n'),
        ok(`worktree /repo\x00HEAD ${A}\x00branch refs/heads/main\x00\x00`),
      ],
      platforms: UNIX,
    }),
    v('worktrees outside a repository', 'worktrees', [], { replies: [NOT_A_REPO] }),
    v('worktrees a path with a newline', 'worktrees', [], {
      replies: [ok(`worktree /repo/a\nb\x00HEAD ${A}\x00detached\x00\x00`)],
      platforms: UNIX,
    }),
    v('worktreeAdd', 'worktreeAdd', ['../wt']),
    v('worktreeAdd a new branch from a start point', 'worktreeAdd', ['../wt'], {
      options: { branch: 'feature', startPoint: 'origin/main' },
    }),
    v('worktreeAdd reset branch', 'worktreeAdd', ['../wt'], {
      options: { branch: 'feature', resetBranch: true },
    }),
    v('worktreeAdd detached', 'worktreeAdd', ['../wt'], {
      options: { detach: true, startPoint: A },
    }),
    v('worktreeAdd with a hooks path', 'worktreeAdd', ['../wt'], {
      options: { branch: 'x', hooksPath: '/dev/null' },
    }),
    v('worktreeAdd with a hooks path and client config', 'worktreeAdd', ['../wt'], {
      client: { config: [['core.fsmonitor', 'false']] },
      options: { hooksPath: '' },
    }),
    v('worktreeAdd branch and detach', 'worktreeAdd', ['../wt'], {
      options: { branch: 'x', detach: true },
    }),
    v('worktreeAdd fails', 'worktreeAdd', ['../wt'], {
      replies: [exit(128, "fatal: '../wt' already exists\n")],
    }),
    dash('path', 'worktreeAdd', ['-x']),
    dash('branch', 'worktreeAdd', ['wt'], { branch: '-b' }),
    dash('startPoint', 'worktreeAdd', ['wt'], { startPoint: '-x' }),
    v('worktreeRemove', 'worktreeRemove', ['../wt']),
    v('worktreeRemove force', 'worktreeRemove', ['../wt'], { options: { force: true } }),
    dash('path', 'worktreeRemove', ['-f']),
    v('worktreeMove', 'worktreeMove', ['../a', '../b']),
    v('worktreeMove force', 'worktreeMove', ['../a', '../b'], { options: { force: true } }),
    dash('path', 'worktreeMove', ['../a', '-b']),
    v('worktreeLock', 'worktreeLock', ['../wt']),
    v('worktreeLock with a reason', 'worktreeLock', ['../wt'], {
      options: { reason: 'on a USB stick' },
    }),
    v('worktreeLock a reason that starts with -', 'worktreeLock', ['../wt'], {
      options: { reason: '-x' },
    }),
    dash('path', 'worktreeLock', ['-x']),
    v('worktreeUnlock', 'worktreeUnlock', ['../wt']),
    v('worktreeUnlock fails', 'worktreeUnlock', ['../wt'], {
      replies: [exit(128, "fatal: '../wt' is not locked\n")],
    }),
    v('worktreePrune', 'worktreePrune', [], {
      replies: [
        ok(
          '',
          'Removing worktrees/gone: gitdir file points to non-existent location\nRemoving worktrees/old: not a valid directory\n',
        ),
      ],
    }),
    v('worktreePrune dry run with an expiry', 'worktreePrune', [], {
      options: { dryRun: true, expire: '3.days.ago' },
      replies: [ok('', 'Removing worktrees/x: gitdir file points to non-existent location\n')],
    }),
    v('worktreePrune nothing', 'worktreePrune', [], { replies: [ok('')] }),
    v('worktreePrune skips a line it cannot read', 'worktreePrune', [], {
      replies: [ok('', 'warning: something\nRemoving worktrees/x: reason\n')],
    }),
    v('worktreePrune strict fails on a line it cannot read', 'worktreePrune', [], {
      options: { strict: true },
      replies: [ok('', 'warning: something\nRemoving worktrees/x: reason\n')],
    }),
    v('worktreePrune strict passes a clean answer', 'worktreePrune', [], {
      options: { strict: true },
      replies: [ok('', 'Removing worktrees/x: reason\n')],
    }),
    v('worktreePrune reads git 2.34 stdout', 'worktreePrune', [], {
      options: { strict: true },
      replies: [
        ok('Removing worktrees/old: not a valid directory\n', 'Removing worktrees/new: reason\n'),
      ],
    }),
    v('worktreePrune strict names an unreadable stdout line', 'worktreePrune', [], {
      options: { strict: true },
      replies: [ok('Removing worktrees/x: reason\nhello\r\n', 'warning: later\n')],
    }),
    v('worktreePrune strict names an unreadable line under a prune line', 'worktreePrune', [], {
      options: { strict: true },
      replies: [ok('', 'Removing worktrees/x: reason\n  \nwarning: something\n')],
    }),
    v('worktreePrune a CRLF answer', 'worktreePrune', [], {
      replies: [ok('', 'Removing worktrees/x: reason\r\n')],
    }),
    dash('expire', 'worktreePrune', [], { expire: '-x' }),
    v('worktreeCreate makes a new branch', 'worktreeCreate', ['wts', 'feature', 'one'], {
      fs: {},
      replies: [ok('')],
      platforms: UNIX,
    }),
    v('worktreeCreate checks out an existing branch', 'worktreeCreate', ['wts', 'feature', 'one'], {
      fs: {},
      replies: [ok('refs/heads/feature\n')],
      platforms: UNIX,
    }),
    v('worktreeCreate with a hooks path', 'worktreeCreate', ['wts', 'feature', 'one'], {
      fs: {},
      options: { hooksPath: '/dev/null' },
      replies: [ok('')],
      platforms: UNIX,
    }),
    v(
      'worktreeCreate an existing folder runs nothing',
      'worktreeCreate',
      ['wts', 'feature', 'one'],
      { fs: { dirs: ['wts/one'] }, platforms: UNIX },
    ),
    v('worktreeCreate refuses an id with a slash', 'worktreeCreate', ['wts', 'feature', 'a/b'], {
      fs: {},
      platforms: UNIX,
    }),
    v('worktreeCreate refuses an id of ..', 'worktreeCreate', ['wts', 'feature', '..'], {
      fs: {},
      platforms: UNIX,
    }),
    v('worktreeCreate refuses an empty id', 'worktreeCreate', ['wts', 'feature', ''], {
      fs: {},
      platforms: UNIX,
    }),
    v(
      'worktreeCreate refuses a branch that starts with -',
      'worktreeCreate',
      ['wts', '-x', 'one'],
      { fs: {}, platforms: UNIX },
    ),
    v('worktreeIsHealthy', 'worktreeIsHealthy', ['wt'], {
      fs: { dirs: ['wt'] },
      replies: [ok('<root>/wt\n'), ok(`${A}\n`)],
      platforms: UNIX,
    }),
    v('worktreeIsHealthy on a bound client asks without the binding', 'worktreeIsHealthy', ['wt'], {
      client: { gitDir: '/srv/repo.git', workTree: '/srv/tree' },
      fs: { dirs: ['wt'] },
      replies: [ok('<root>/wt\n'), ok(`${A}\n`)],
      platforms: UNIX,
    }),
    v(
      'worktreeIsHealthy on a client whose env picks a repository asks without it',
      'worktreeIsHealthy',
      ['wt'],
      {
        client: { env: { GIT_DIR: '/srv/repo.git', GIT_WORK_TREE: '/srv/tree', KEEP: 'yes' } },
        fs: { dirs: ['wt'] },
        replies: [ok('<root>/wt\n'), ok(`${A}\n`)],
        platforms: UNIX,
      },
    ),
    v('worktreeIsHealthy of a missing folder runs nothing', 'worktreeIsHealthy', ['wt'], {
      fs: {},
      platforms: UNIX,
    }),
    v('worktreeIsHealthy of a folder in another checkout', 'worktreeIsHealthy', ['wt'], {
      fs: { dirs: ['wt'] },
      replies: [ok('<root>\n')],
      platforms: UNIX,
    }),
    v('worktreeIsHealthy outside a repository', 'worktreeIsHealthy', ['wt'], {
      fs: { dirs: ['wt'] },
      replies: [NOT_A_REPO],
      platforms: UNIX,
    }),
    v('worktreeIsHealthy with no history', 'worktreeIsHealthy', ['wt'], {
      fs: { dirs: ['wt'] },
      replies: [ok('<root>/wt\n'), exit(1)],
      platforms: UNIX,
    }),
    v('worktreeIsHealthy with an unreadable HEAD', 'worktreeIsHealthy', ['wt'], {
      fs: { dirs: ['wt'] },
      replies: [ok('<root>/wt\n'), exit(128, 'fatal: bad object HEAD\n')],
      platforms: UNIX,
    }),
    v('worktreeDiscard', 'worktreeDiscard', ['wt'], { fs: { dirs: ['wt'] }, platforms: UNIX }),
    v('worktreeDiscard of a missing folder runs nothing', 'worktreeDiscard', ['wt'], {
      fs: {},
      platforms: UNIX,
    }),
    v('worktreeDiscard fails', 'worktreeDiscard', ['wt'], {
      fs: { dirs: ['wt'] },
      replies: [exit(128, "fatal: '<root>/wt' is not a working tree\n")],
      platforms: UNIX,
    }),
  ],
}

sections['verb_write'] = {
  description:
    'Commits, reverts, merges and rebases, branch deletion, gc and maintenance, including the composed commitOnly and revertOnly.',
  cases: [
    v('commit', 'commit', [], { options: { message: 'Subject' } }),
    v('commit with a body and every flag', 'commit', [], {
      options: {
        message: 'Subject',
        body: 'Body\n\nmore',
        allowEmpty: true,
        amend: true,
        noVerify: true,
        signoff: true,
        author: 'A U Thor <a@example.com>',
      },
    }),
    v('commit only paths', 'commit', [], { options: { message: 'x', paths: ['a.txt', 'b c'] } }),
    v('commit a message file', 'commit', [], { options: { messageFile: '.git/MSG' } }),
    v('commit a message on stdin', 'commit', [], { options: { messageStdin: 'From stdin\n' } }),
    v('commit no message amends with the old one', 'commit', [], { options: { amend: true } }),
    v('commit an empty path list is refused', 'commit', [], {
      options: { message: 'x', paths: [] },
    }),
    v('commit a message that starts with -', 'commit', [], { options: { message: '-x' } }),
    v('commit nothing to commit fails', 'commit', [], {
      options: { message: 'x' },
      replies: [exit(1, '', 'On branch main\nnothing to commit, working tree clean\n')],
    }),
    dash('path', 'commit', [], { message: 'x', paths: ['-a'] }),
    dash('author', 'commit', [], { message: 'x', author: '-x' }),
    v('commitOnly', 'commitOnly', [['a.txt', '*.md'], 'Only these'], {
      replies: [ok(), ok(`${A}\n`)],
    }),
    v('commitOnly with an author', 'commitOnly', [['a'], 'm'], {
      options: { author: 'A <a@b>' },
      replies: [ok(), ok(`${A}\n`)],
    }),
    v('commitOnly with no HEAD afterwards fails', 'commitOnly', [['a'], 'm'], {
      replies: [ok(), exit(1)],
    }),
    v('commitOnly fails', 'commitOnly', [['a'], 'm'], {
      replies: [exit(1, 'error: hook declined\n')],
    }),
    v('commitOnly of no paths is refused', 'commitOnly', [[], 'm']),
    // The calls: `diff-tree` (commitPaths), `rev-parse --git-path` for the
    // markers of an operation under way, `diff --cached --quiet`, `revert
    // --no-commit`, `diff --cached --quiet` again, `commit`, `rev-parse HEAD`;
    // a rollback is `reset --merge HEAD --`, then `revert --quit`. A marker
    // counts when its file exists under `<root>`.
    v('revertOnly', 'revertOnly', [A, 'Revert it'], {
      fs: {},
      replies: [ok('a.txt\x00b\x00'), MARKERS, ok(), ok(), exit(1), ok(), ok(`${B}\n`)],
      platforms: UNIX,
    }),
    v('revertOnly with an author', 'revertOnly', [A, 'Revert it'], {
      options: { author: 'A <a@b>' },
      fs: {},
      replies: [ok('a\x00'), MARKERS, ok(), ok(), exit(1), ok(), ok(`${B}\n`)],
      platforms: UNIX,
    }),
    v('revertOnly of a commit with no paths is null', 'revertOnly', [A, 'm'], {
      replies: [ok('')],
    }),
    v(
      'revertOnly of a commit already undone quits the revert and is null',
      'revertOnly',
      [A, 'm'],
      {
        fs: {},
        replies: [ok('a\x00'), MARKERS, ok(), ok(), ok(), ok()],
        platforms: UNIX,
      },
    ),
    ...(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'sequencer/todo'] as const).map((marker) =>
      v(`revertOnly refuses with ${marker} under way`, 'revertOnly', [A, 'm'], {
        fs: { files: { [`.git/${marker}`]: 'x\n' } },
        replies: [ok('a\x00'), MARKERS],
        platforms: UNIX,
      }),
    ),
    v('revertOnly refuses when anything is staged', 'revertOnly', [A, 'm'], {
      fs: {},
      replies: [ok('a\x00'), MARKERS, exit(1)],
      platforms: UNIX,
    }),
    v('revertOnly a conflict rolls back and fails', 'revertOnly', [A, 'm'], {
      fs: {},
      replies: [
        ok('a\x00b\x00'),
        MARKERS,
        ok(),
        exit(
          1,
          "error: could not revert aaaaaaa... x\nhint: after resolving the conflicts, mark the corrected paths\nhint: with 'git add <paths>' or 'git rm <paths>'\n",
        ),
        ok(),
        ok(),
      ],
      platforms: UNIX,
    }),
    v('revertOnly a commit failure rolls back and fails', 'revertOnly', [A, 'm'], {
      fs: {},
      replies: [ok('a\x00'), MARKERS, ok(), ok(), exit(1), exit(1, 'error: hook\n'), ok(), ok()],
      platforms: UNIX,
    }),
    v(
      'revertOnly a rollback git refuses is reported and leaves the revert',
      'revertOnly',
      [A, 'm'],
      {
        // A pre-commit hook rewrote `f` and failed, printing nothing: `MM f`,
        // which the reset refuses.
        fs: {},
        replies: [
          ok('f\x00'),
          MARKERS,
          ok(),
          ok(),
          exit(1),
          exit(1),
          exit(
            128,
            "error: Entry 'f' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision 'HEAD'.\n",
          ),
        ],
        platforms: UNIX,
      },
    ),
    v('revertOnly a conflict whose rollback git refuses names both steps', 'revertOnly', [A, 'm'], {
      fs: {},
      replies: [
        ok('f\x00'),
        MARKERS,
        ok(),
        exit(1, 'error: could not revert aaaaaaa... x\n'),
        exit(
          128,
          "error: Entry 'f' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision 'HEAD'.\n",
        ),
      ],
      platforms: UNIX,
    }),
    v('revertOnly a revert git refuses leaves the tree alone', 'revertOnly', [A, 'm'], {
      // An unstaged edit to `b`, which the revert reaches through a rename.
      fs: {},
      replies: [
        ok('a\x00'),
        MARKERS,
        ok(),
        exit(
          128,
          'error: Your local changes to the following files would be overwritten by merge:\n\tb\nPlease commit your changes or stash them before you merge.\nAborting\nfatal: revert failed\n',
        ),
      ],
      platforms: UNIX,
    }),
    v('revertOnly with no HEAD after the commit fails', 'revertOnly', [A, 'm'], {
      fs: {},
      replies: [ok('a\x00'), MARKERS, ok(), ok(), exit(1), ok(), exit(1)],
      platforms: UNIX,
    }),
    dash('rev', 'revertOnly', ['-x', 'm']),
    v('revert', 'revert', [A]),
    v('revert no commit with a mainline', 'revert', [A], {
      options: { noCommit: true, mainline: 1 },
    }),
    v('revert a mainline of 0 is refused', 'revert', [A], { options: { mainline: 0 } }),
    v('revert conflict fails', 'revert', [A], { replies: [exit(1, 'error: could not revert\n')] }),
    dash('rev', 'revert', ['--continue']),
    v('revertAbort', 'revertAbort', []),
    v('revertQuit', 'revertQuit', []),
    v('maintenanceRun', 'maintenanceRun', []),
    v('maintenanceRun with every option', 'maintenanceRun', [], {
      options: { tasks: ['gc', 'commit-graph'], auto: true, quiet: true },
    }),
    dash('task', 'maintenanceRun', [], { tasks: ['-x'] }),
    v('deleteBranch', 'deleteBranch', ['feature']),
    v('deleteBranch force', 'deleteBranch', ['feature'], { options: { force: true } }),
    v('deleteBranch not merged fails', 'deleteBranch', ['feature'], {
      replies: [exit(1, "error: the branch 'feature' is not fully merged\n")],
    }),
    dash('branch', 'deleteBranch', ['-D']),
    v('gc', 'gc', []),
    v('gc with every option', 'gc', [], {
      options: { auto: true, aggressive: true, prune: 'now', quiet: true },
    }),
    v('gc no prune', 'gc', [], { options: { prune: false } }),
    dash('prune', 'gc', [], { prune: '-x' }),
    v('merge fast-forward', 'merge', ['feature'], {
      replies: [ok('Updating aaa..bbb\nFast-forward\n a | 1 +\n')],
    }),
    v('merge already up to date', 'merge', ['feature'], { replies: [ok('Already up to date.\n')] }),
    v('merge a merge commit', 'merge', ['feature'], {
      options: { noFf: true, message: 'Merge it' },
      replies: [ok("Merge made by the 'ort' strategy.\n")],
    }),
    v('merge no commit ff only', 'merge', ['feature'], {
      options: { noCommit: true, ffOnly: true },
      replies: [ok('')],
    }),
    v('merge conflict', 'merge', ['feature'], {
      replies: [
        exit(
          1,
          '',
          'Auto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\nAutomatic merge failed; fix conflicts and then commit the result.\n',
        ),
        ok('a.txt\x00b.txt\x00'),
      ],
    }),
    v('merge conflict with rerere', 'merge', ['feature'], {
      replies: [
        exit(
          1,
          "Resolved 'a.txt' using previous resolution.\nRecorded preimage for 'b.txt'\n",
          'CONFLICT (content): Merge conflict in a.txt\nCONFLICT (add/add): Merge conflict in b.txt\nAutomatic merge failed\n',
        ),
      ],
    }),
    v('merge conflict modify/delete', 'merge', ['feature'], {
      replies: [
        exit(
          1,
          '',
          'CONFLICT (modify/delete): gone.txt deleted in HEAD and modified in feature.  Version feature of gone.txt left in tree.\nAutomatic merge failed\n',
        ),
      ],
    }),
    v('merge conflict on a path with spaces, twice', 'merge', ['feature'], {
      replies: [
        exit(
          1,
          '',
          'CONFLICT (content): Merge conflict in a b.txt\nCONFLICT (content): Merge conflict in a b.txt\n',
        ),
      ],
    }),
    v('merge failure that is no conflict', 'merge', ['nope'], {
      replies: [exit(1, 'merge: nope - not something we can merge\n')],
    }),
    v('merge failure with no unmerged paths', 'merge', ['feature'], {
      replies: [exit(1, 'error: Your local changes would be overwritten\n'), ok('')],
    }),
    v('merge refused by a hook after a clean auto-merge', 'merge', ['feature'], {
      replies: [exit(1, 'refused\n', 'Auto-merging a.txt\n')],
    }),
    v('merge conflict git gives no path line for', 'merge', ['feature'], {
      replies: [exit(1, '', 'Automatic merge failed; fix conflicts and then commit the result.\n')],
    }),
    dash('ref', 'merge', ['--abort']),
    v('mergeAbort', 'mergeAbort', []),
    v('rebase clean', 'rebase', ['main'], {
      replies: [ok('', 'Successfully rebased and updated refs/heads/feature.\n')],
    }),
    v('rebase up to date', 'rebase', ['main'], {
      replies: [ok('Current branch feature is up to date.\n')],
    }),
    v('rebase up to date, with CRLF', 'rebase', ['main'], {
      replies: [ok('Current branch feature is up to date.\r\n')],
    }),
    v('rebase refused over an unmerged index is a failure', 'rebase', ['main'], {
      replies: [
        exit(1, 'error: cannot rebase: You have unstaged changes.\n', 'a.txt: needs merge\n'),
      ],
    }),
    v('rebase of a detached HEAD up to date', 'rebase', ['main'], {
      replies: [ok('HEAD is up to date.\n')],
    }),
    v('rebase of a commit whose subject says up to date', 'rebase', ['main'], {
      replies: [ok('Applying: docs: say when a cache is up to date\n')],
    }),
    v('rebase with every option', 'rebase', ['main'], {
      options: { autostash: true, upstream: 'origin/main', forkPoint: true },
      replies: [ok('')],
    }),
    v('rebase conflict', 'rebase', ['main'], {
      replies: [
        exit(
          1,
          'error: could not apply abc... x\n',
          'Auto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\n',
        ),
      ],
    }),
    v('rebase CONFLICT on stderr only is a failure', 'rebase', ['main'], {
      replies: [
        exit(1, 'error: could not apply abc... x\nCONFLICT (content): Merge conflict in a.txt\n'),
      ],
    }),
    v('rebase forkPoint with an upstream', 'rebase', ['main'], {
      options: { upstream: 'origin/main', forkPoint: true },
      replies: [ok('')],
    }),
    v('rebase forkPoint', 'rebase', ['main'], { options: { forkPoint: true }, replies: [ok('')] }),
    v('rebase failure that is no conflict', 'rebase', ['nope'], {
      replies: [exit(128, "fatal: invalid upstream 'nope'\n")],
    }),
    v('rebase conflict of the apply backend', 'rebase', ['main'], {
      replies: [
        exit(
          1,
          'error: Failed to merge in the changes.\n',
          'Applying: one\nAuto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\nPatch failed at 0001 one\n',
        ),
      ],
    }),
    v('rebase of the apply backend stopped by an untracked file', 'rebase', ['main'], {
      replies: [
        exit(
          1,
          'error: The following untracked working tree files would be overwritten by merge:\n\tnew.txt\nerror: Failed to merge in the changes.\n',
          'Applying: two\nPatch failed at 0002 two\n',
        ),
      ],
    }),
    dash('onto', 'rebase', ['-i']),
    v('rebaseAbort', 'rebaseAbort', []),
    v('rebaseContinue', 'rebaseContinue', [], { replies: [ok('')] }),
    v('rebaseContinue with a path still unmerged', 'rebaseContinue', [], {
      replies: [
        exit(
          1,
          '',
          'a.txt: needs merge\nYou must edit all merge conflicts and then\nmark them as resolved using git add\n',
        ),
      ],
    }),
    v('rebaseContinue with a path still unmerged, with CRLF', 'rebaseContinue', [], {
      replies: [
        exit(
          1,
          '',
          'a.txt: needs merge\r\nYou must edit all merge conflicts and then\r\nmark them as resolved using git add\r\n',
        ),
      ],
    }),
    v('rebaseContinue with an unstaged change and no conflict', 'rebaseContinue', [], {
      replies: [
        exit(
          1,
          '',
          'You must edit all merge conflicts and then\nmark them as resolved using git add\n',
        ),
      ],
    }),
    v(
      'rebaseContinue stopped after a commit whose subject says needs merge',
      'rebaseContinue',
      [],
      {
        replies: [
          exit(
            1,
            'error: The following untracked working tree files would be overwritten by merge:\n\tnew.txt\n',
            '[detached HEAD 1a2b3c4] wip: needs merge\n 1 file changed, 1 insertion(+)\n',
          ),
        ],
      },
    ),
    v('rebaseContinue stopped by an untracked file', 'rebaseContinue', [], {
      replies: [
        exit(
          1,
          'Rebasing (2/2)\rerror: The following untracked working tree files would be overwritten by merge:\n\tnew.txt\n',
          '[detached HEAD 1a2b3c4] one\n 1 file changed, 1 insertion(+)\n',
        ),
      ],
    }),
    v('rebaseContinue conflict', 'rebaseContinue', [], {
      replies: [
        exit(
          1,
          "Resolved 'a.txt' using previous resolution.\n",
          'CONFLICT (content): Merge conflict in b.txt\n',
        ),
      ],
    }),
  ],
}

// ---------------------------------------------------------------- the other sections

sections['url_parse_remote_url'] = {
  description:
    '`parseRemoteUrl(url)`: the host, port, owner and repository of a git remote URL, or null.',
  cases: urlCases(),
}
sections['url_parse_remote_repo'] = {
  description:
    '`parseRemoteRepo(url)`: the host, owner and repository hosted-git-info reads from a remote URL, or null.',
  cases: urlCases(),
}
sections['url_parse_git_url'] = {
  description:
    '`parseGitUrl(ref)`: the hosted-git-info reading of a git reference (`type` is the Rust `kind`), or null.',
  cases: urlCases(),
}
sections['url_is_ssh_remote'] = {
  description: '`isSshRemote(url)`: whether the URL reaches its host over SSH.',
  cases: urlCases(),
}
sections['url_git_ssh_url'] = {
  description: '`gitSshUrl(ref)`: the SSH clone URL of a hosted reference, or null.',
  cases: urlCases(),
}
sections['url_parse_repo_ref'] = {
  description:
    '`parseRepoRef(input, protocol)`: an `owner/repo` or URL reference read for cloning, with its clone URL for the protocol (default https), or null.',
  cases: REPO_REFS.map(([input, protocol]) => ({
    name: `${JSON.stringify(input)}${protocol === undefined ? '' : ` over ${protocol}`}`,
    input: protocol === undefined ? { input } : { input, protocol },
  })),
}
sections['url_read_remote'] = {
  description:
    '`readRemote(url, resolver)`: `parseRemoteRepo` with an SSH host alias resolved. `aliases` maps an alias to the host the resolver gives; an alias it does not hold resolves to nothing.',
  cases: READ_REMOTES.map(([url, aliases]) => ({
    name: `${JSON.stringify(url)}${
      aliases === undefined
        ? ''
        : ` with ${Object.entries(aliases)
            .map(([a, h]) => `${a}=${h}`)
            .join(',')}`
    }`,
    input: aliases === undefined ? { url } : { url, aliases },
  })),
}
sections['url_same_repo'] = {
  description: '`sameRepo(a, b)`: owner and repo in any case, and the host when both name one.',
  cases: SAME_REPO.map(([a, b], n) => ({ name: `pair ${n + 1}`, input: { a, b } })),
}
sections['classify_failure'] = {
  description:
    'The failure a client reads from a failed run (`rawChecked` over a fake runner): kind (the libraries\' own spelling), message, hint, detail, exit code and argv. `reply` is the run; `argv` defaults to `["status"]`.',
  cases: CLASSIFY.map(([name, reply, argv]) => ({
    name,
    input: argv === undefined ? { reply } : { reply, argv },
    ...(reply.outputIncomplete === true ? { skip: OUTPUT_INCOMPLETE_SKIP } : {}),
  })),
}
sections['parse_status_v2'] = {
  description:
    "`parseStatusV2(stdout)`: `git status --porcelain=v2 --branch -z` read into a report (TypeScript's entry shape), or null for output it cannot read.",
  cases: STATUS_V2.map(([name, stdout]) => ({ name: name!, input: { stdout } })),
}
sections['parse_ref_rows'] = {
  description:
    '`parseRefRows(rows)`: `<sha>\\t<ref>` rows read into `{ sha, ref }` (Rust `refname`).',
  cases: REF_ROWS.map(([name, rows]) => ({ name, input: { rows } })),
}
sections['parse_git_version'] = {
  description:
    '`parseGitVersion(output)`: a `git --version` answer read into its numbers and text, or null.',
  cases: VERSIONS.map((output) => ({ name: JSON.stringify(output), input: { output } })),
}
sections['git_supports'] = {
  description:
    '`gitSupports(feature, have)`: whether a git of version `have` has a feature of the table.',
  cases: (
    ['merge-tree --write-tree', 'merge-tree --merge-base', 'worktree list -z'] as const
  ).flatMap((feature) =>
    ['2.34.0', '2.36.0', '2.37.9', '2.38.0', '2.39.5', '2.40.0', '3.0.0'].map((have) => ({
      name: `${feature} on ${have}`,
      input: { feature, have },
    })),
  ),
}
sections['empty_tree_id'] = {
  description: "`emptyTreeId(format)`: the empty tree's id in each object format.",
  cases: ['sha1', 'sha256'].map((format) => ({ name: format, input: { format } })),
}
sections['force_with_lease_arg'] = {
  description:
    '`forceWithLeaseArg(lease)`: the `--force-with-lease=<ref>:<expect>` argument, or a refusal (`fails`, kind `refused`).',
  cases: [
    { name: 'a pinned lease', input: { ref: 'refs/heads/x', expect: A } },
    { name: 'an absent lease', input: { ref: 'refs/heads/x', expect: null } },
    { name: 'an empty ref', input: { ref: '', expect: A } },
    { name: 'an empty expect', input: { ref: 'refs/heads/x', expect: '' } },
  ],
}
sections['constants'] = {
  description:
    'The exported constants: `REF_FORMAT`, the empty tree ids, `REPOSITORY_VARS`, `GIT_FLOOR`, the feature table (name, minimum, fallback) and the push rejection table.',
  cases: [
    'REF_FORMAT',
    'EMPTY_TREE_SHA1',
    'EMPTY_TREE_SHA256',
    'REPOSITORY_VARS',
    'GIT_FLOOR',
    'GIT_FEATURES',
    'PUSH_REJECTIONS',
  ].map((constant) => ({ name: constant, input: { constant } })),
}
sections['git_config_env'] = {
  description:
    '`gitConfigEnv(entries, parent)`: the `GIT_CONFIG_*` variables that pass `entries` to git over the parent environment `parent`.',
  cases: [
    { name: 'one entry over nothing', input: { entries: [['core.hooksPath', '/dev/null']] } },
    {
      name: 'two entries',
      input: {
        entries: [
          ['a.b', '1'],
          ['c.d', 'x y'],
        ],
      },
    },
    {
      name: 'over an inherited count',
      input: { entries: [['a.b', '1']], parent: { GIT_CONFIG_COUNT: '2' } },
    },
    {
      name: 'over a bad inherited count',
      input: { entries: [['a.b', '1']], parent: { GIT_CONFIG_COUNT: 'x' } },
    },
    {
      name: 'over a negative inherited count',
      input: { entries: [['a.b', '1']], parent: { GIT_CONFIG_COUNT: '-3' } },
    },
    {
      name: 'over inherited parameters',
      input: { entries: [['a.b', '1']], parent: { GIT_CONFIG_PARAMETERS: "  'x.y'='z'  " } },
    },
    { name: 'a value with a quote', input: { entries: [['a.b', "it's"]] } },
    { name: 'no entries', input: { entries: [], parent: { GIT_CONFIG_COUNT: '1' } } },
  ],
}
sections['hooks_off_env'] = {
  description:
    '`hooksOffEnv(parent)`: the variables that turn hooks off over the parent environment `parent`.',
  cases: [
    { name: 'over nothing', input: {} },
    {
      name: 'over an inherited count and parameters',
      input: { parent: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_PARAMETERS: "'a.b'='c'" } },
    },
  ],
}
sections['without_repository_vars'] = {
  description:
    '`withoutRepositoryVars(runner)`: the environment entries the wrapped runner is given for a call that sets `env` (`null` removes a variable).',
  cases: [
    { name: 'a call with no env', input: {} },
    { name: 'a call env is kept', input: { env: { A_VAR: '1' } } },
    {
      name: 'a call value for a repository variable wins',
      input: { env: { GIT_CEILING_DIRECTORIES: '/home', GIT_DIR: '/x' } },
    },
  ],
}

const GITDIR = '/w/.git'
sections['resolve_git_dirs'] = {
  description:
    "`resolveGitDirs(dir, { fs, invalid })` over a virtual file system: `files` maps a path to its text, `dirs` lists folders (a file's folders exist too), and `links` maps a path to what it resolves to. `returns` is the answer; `fails` a `.git` file that does not start with `gitdir: `, when `invalid` is not `null`. Unix paths, so unix-only.",
  cases: [
    { name: 'a checkout', input: { dir: '/w', dirs: [GITDIR] } },
    { name: 'no .git', input: { dir: '/w', dirs: ['/w'] } },
    {
      name: 'a linked worktree',
      input: {
        dir: '/wt',
        files: {
          '/wt/.git': 'gitdir: /w/.git/worktrees/wt\n',
          '/w/.git/worktrees/wt/commondir': '../..\n',
          '/w/.git/worktrees/wt/gitdir': '/wt/.git\n',
        },
        dirs: [GITDIR],
      },
    },
    {
      name: 'a linked worktree with a relative gitdir',
      input: {
        dir: '/wt',
        files: {
          '/wt/.git': 'gitdir: ../w/.git/worktrees/wt',
          '/w/.git/worktrees/wt/commondir': '../..',
          '/w/.git/worktrees/wt/gitdir': '/wt/.git',
        },
      },
    },
    {
      name: 'a back-link to another place',
      input: {
        dir: '/wt',
        files: {
          '/wt/.git': 'gitdir: /w/.git/worktrees/wt\n',
          '/w/.git/worktrees/wt/commondir': '../..\n',
          '/w/.git/worktrees/wt/gitdir': '/moved/.git\n',
        },
      },
    },
    {
      name: 'a pruned record',
      input: {
        dir: '/wt',
        files: { '/wt/.git': 'gitdir: /w/.git/worktrees/wt\n' },
        dirs: [GITDIR],
      },
    },
    {
      name: 'a submodule',
      input: {
        dir: '/w/sub',
        files: {
          '/w/sub/.git': 'gitdir: ../.git/modules/sub\n',
          '/w/.git/modules/sub/HEAD': 'ref: refs/heads/main\n',
        },
      },
    },
    {
      name: 'a .git file with CRLF',
      input: {
        dir: '/wt',
        files: {
          '/wt/.git': 'gitdir: /w/.git/worktrees/wt\r\n',
          '/w/.git/worktrees/wt/commondir': '../..\r\n',
        },
      },
    },
    {
      name: 'a .git file with no gitdir line',
      input: { dir: '/wt', files: { '/wt/.git': 'nonsense\n' } },
    },
    {
      name: 'a .git file with no gitdir line, invalid null',
      input: { dir: '/wt', files: { '/wt/.git': 'nonsense\n' }, invalid: 'null' },
    },
    {
      name: 'a .git file whose gitdir line is not first',
      input: { dir: '/wt', files: { '/wt/.git': 'junk\ngitdir: /w/.git/worktrees/wt\n' } },
    },
    {
      name: 'a .git file with no space after gitdir:',
      input: { dir: '/wt', files: { '/wt/.git': 'gitdir:/w/.git/worktrees/wt\n' } },
    },
    {
      name: 'a .git file that names an empty path',
      input: { dir: '/wt', files: { '/wt/.git': 'gitdir: \r\n' }, invalid: 'null' },
    },
    {
      name: 'a .git file whose path keeps its trailing spaces',
      input: {
        dir: '/wt',
        files: { '/wt/.git': 'gitdir: /w/.git/worktrees/wt  \n\n' },
        dirs: ['/w/.git/worktrees/wt  '],
      },
    },
    {
      name: 'a commondir that is absolute',
      input: {
        dir: '/wt',
        files: { '/wt/.git': 'gitdir: /store/wt\n', '/store/wt/commondir': '/w/.git\n' },
        dirs: [GITDIR],
      },
    },
    {
      name: 'a checkout through a symbolic link',
      input: { dir: '/link', dirs: ['/real/.git'], links: { '/link': '/real' } },
    },
    { name: 'a relative dir', input: { dir: 'w', dirs: [] } },
  ].map((c) => ({ ...c, platforms: UNIX })),
}

// ---------------------------------------------------------------- push recordings

interface PushRecording {
  git: string
  cases: { name: string; argv: string[]; exitCode: number; stdout: string; stderr: string }[]
}

const PUSH_DIR = join(import.meta.dirname, 'fixtures/push')
sections['push_report'] = {
  description:
    'The `push` report read from `git push --porcelain` answers recorded from real gits (`tests/fixtures/push/` in the TypeScript package, written by `record-push.mjs`): the case runs `push("origin", "HEAD:refs/heads/main")` and the recorded answer is its one reply.',
  cases: readdirSync(PUSH_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => {
      const rec = JSON.parse(readFileSync(join(PUSH_DIR, f), 'utf8')) as PushRecording
      return rec.cases.map((c) => ({
        name: `git ${rec.git}: ${c.name}`,
        input: { exitCode: c.exitCode, stdout: c.stdout, stderr: c.stderr },
      }))
    }),
}

export const SECTIONS = sections
