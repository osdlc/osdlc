/**
 * The descriptor format: the system description's examples, bad files and the
 * field path each names, the YAML reader, and the shipped JSON Schema.
 */

import { Ajv2020 } from 'ajv/dist/2020.js'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'

import { DESCRIPTOR_SCHEMA_FILE, descriptorSchemaText } from '../scripts/write-descriptor-schema.ts'
import {
  DESCRIPTOR_SCHEMA_URL,
  DescriptorError,
  DescriptorSchema,
  descriptorIssues,
  descriptorJsonSchema,
  isEntryName,
  isFolder,
  isLock,
  isPathsName,
  parseDescriptor,
  readDescriptor,
} from '../src/descriptor/schema.ts'
import { tempHome } from '../src/testing.ts'

// The examples as the system description gives them.

const UV = `# yaml-language-server: $schema=${DESCRIPTOR_SCHEMA_URL}
descriptor: 1
store: uv # the research corpus slug it was drafted from; optional
detect:
  any: [{ onPath: uv }, { exists: cache }]
paths:
  cache: { all: ~/.cache/uv }
candidates:
  - path: cache
    costDescription: re-download
    command: [uv, cache, prune, --cache-dir, '{path}']
    removes: unused
inUse:
  processes: [uv]
`

const HUGGING_FACE = `descriptor: 1
store: huggingface-hub
paths:
  hub: { all: ~/.cache/huggingface/hub }
candidates:
  - path: hub
    glob: 'models--*/'
    costDescription: re-download
    idleHours: 720
`

const PNPM = `descriptor: 1
store: pnpm
vars:
  STORE:
    - command: [pnpm, store, path]
    - value: { macos: ~/Library/pnpm/store, linux: '\${XDG_DATA_HOME}/pnpm/store' }
paths:
  store: { all: '\${STORE}' }
candidates:
  - path: store
    costDescription: re-download
    command: [pnpm, store, prune, --store-dir, '{path}']
    removes: unused
inUse:
  processes: [pnpm]
`

const GO = `descriptor: 1
store: go
detect:
  any: [{ onPath: go }, { exists: modcache }]
vars:
  GOPATH:
    - env: GOPATH
    - value: ~/go
  GOMODCACHE:
    - env: GOMODCACHE
    - command: [go, env, GOMODCACHE]
    - value: '\${GOPATH}/pkg/mod'
  GOCACHE:
    - env: GOCACHE
    - command: [go, env, GOCACHE]
    - value: { macos: ~/Library/Caches/go-build, linux: '\${XDG_CACHE_HOME}/go-build' }
paths:
  modcache: { all: '\${GOMODCACHE}' }
  buildcache: { all: '\${GOCACHE}' }
candidates:
  - path: modcache
    costDescription: re-download
    idleHours: 720
    command: [go, clean, -modcache]
    env: { GOMODCACHE: '{path}' }
    removes: all
  - path: buildcache
    costDescription: rebuild
    idleHours: 168
    command: [go, clean, -cache]
    env: { GOCACHE: '{path}' }
    removes: all
`

/** The fragments the description gives, each in the smallest descriptor that holds it. */
const PIP_PER_OS = `descriptor: 1
paths:
  cache: { macos: ~/Library/Caches/pip, linux: ~/.cache/pip }
candidates:
  - { path: cache, costDescription: re-download }
`

const PNPM_TIER_1 = `descriptor: 1
paths: { store: { macos: ~/Library/pnpm/store, linux: ~/.local/share/pnpm/store } }
candidates:
  - { path: store, costDescription: re-download }
`

const DOTNET_PROJECT = `descriptor: 1
paths:
  nuget: { all: ~/.nuget/packages }
candidates:
  - { path: nuget, costDescription: re-download }
project:
  - { dir: bin, marker: '*.csproj', costDescription: rebuild }
  - { dir: obj, marker: '*.csproj', costDescription: rebuild }
`

const TIER_1 = { UV, HUGGING_FACE, PIP_PER_OS, PNPM_TIER_1, DOTNET_PROJECT }
const TIER_2 = { PNPM, GO }

const ajv = new Ajv2020({ allErrors: true, strict: false })
const shippedText = readFileSync(DESCRIPTOR_SCHEMA_FILE, 'utf8')
const jsonSchema = ajv.compile(JSON.parse(shippedText))

/** The issues `parseDescriptor` throws for `text`; empty when it reads. */
function issues(text: string): readonly string[] {
  try {
    parseDescriptor(text, 'x.yaml')
    return []
  } catch (err) {
    if (err instanceof DescriptorError) return err.issues
    throw err
  }
}

describe("the system description's examples", () => {
  test.each(Object.entries({ ...TIER_1, ...TIER_2 }))('%s reads', (_, text) => {
    expect(issues(text)).toEqual([])
  })

  test.each(Object.entries({ ...TIER_1, ...TIER_2 }))(
    '%s validates against the zod schema and the shipped JSON Schema',
    (_, text) => {
      const value: unknown = parse(text)
      expect(DescriptorSchema.safeParse(value).error?.issues).toBeUndefined()
      expect(jsonSchema(value), JSON.stringify(jsonSchema.errors)).toBe(true)
    },
  )

  test('uv reads to what the file says', () => {
    expect(parseDescriptor(UV, 'uv.yaml')).toEqual({
      descriptor: 1,
      store: 'uv',
      detect: { any: [{ onPath: 'uv' }, { exists: 'cache' }] },
      paths: { cache: { all: '~/.cache/uv' } },
      candidates: [
        {
          path: 'cache',
          costDescription: 're-download',
          command: ['uv', 'cache', 'prune', '--cache-dir', '{path}'],
          removes: 'unused',
        },
      ],
      inUse: { processes: ['uv'] },
    })
  })

  test('go reads its variables in the order written', () => {
    expect(parseDescriptor(GO, 'go.yaml').vars).toEqual({
      GOPATH: [{ env: 'GOPATH' }, { value: '~/go' }],
      GOMODCACHE: [
        { env: 'GOMODCACHE' },
        { command: ['go', 'env', 'GOMODCACHE'] },
        { value: '${GOPATH}/pkg/mod' },
      ],
      GOCACHE: [
        { env: 'GOCACHE' },
        { command: ['go', 'env', 'GOCACHE'] },
        { value: { macos: '~/Library/Caches/go-build', linux: '${XDG_CACHE_HOME}/go-build' } },
      ],
    })
  })

  test('a built-in variable needs no declaration', () => {
    expect(issues(PIP_PER_OS.replace('~/.cache/pip', "'${XDG_CACHE_HOME}/pip'"))).toEqual([])
    expect(issues(PIP_PER_OS.replace('~/.cache/pip', "'${HOME}/.pip'"))).toEqual([])
  })

  test('a built-in variable needs no declaration in a lock either', () => {
    expect(issues(UV.replace('processes: [uv]', "locks: ['${HOME}/.cache/uv/.lock']"))).toEqual([])
  })

  test('a ${VAR} in a command argument, an env value or a glob is refused', () => {
    expect(
      issues(
        hfWith(
          "{ path: hub, costDescription: rebuild, command: [go, clean, '${GOCACHE}/x', '{path}'], env: { A: '${B}' }, removes: all }",
        ),
      ),
    ).toEqual([
      'line 5: candidates.0.command.2: ${ is not filled here: variables are filled only in paths, vars and locks',
      'line 5: candidates.0.env.A: ${ is not filled here: variables are filled only in paths, vars and locks',
    ])
    expect(issues(hfWith("{ path: hub, costDescription: rebuild, glob: '${X}/*' }"))).toEqual([
      'line 5: candidates.0.glob: ${ is not filled here: variables are filled only in paths, vars and locks',
    ])
  })

  test('a ${VAR} in a field that is never filled is refused', () => {
    const unfilled = (field: string) =>
      expect.stringContaining(
        `${field}: \${ is not filled here: variables are filled only in paths, vars and locks`,
      )
    expect(issues(UV.replace('processes: [uv]', "processes: ['${JAVA}']"))).toEqual([
      unfilled('inUse.processes.0'),
    ])
    expect(issues(GO.replace('[go, env, GOMODCACHE]', "[go, env, -C, '${HOME}']"))).toEqual([
      unfilled('vars.GOMODCACHE.1.command.3'),
    ])
    expect(
      issues(
        GO.replace(
          '- command: [go, env, GOMODCACHE]',
          "- { command: [go, env, GOMODCACHE], env: { GOPATH: '${HOME}/go' } }",
        ),
      ),
    ).toEqual([unfilled('vars.GOMODCACHE.1.env.GOPATH')])
    expect(
      issues(GO.replace('- command: [go, env, GOMODCACHE]', "- { file: ~/go.toml, key: '${X}' }")),
    ).toEqual([unfilled('vars.GOMODCACHE.1.key')])
    expect(issues(UV.replace('{ onPath: uv }', "{ onPath: '${UV}' }"))).toEqual([
      unfilled('detect.any.0.onPath'),
    ])
    expect(
      issues(
        `${HUGGING_FACE}project:\n  - { dir: '\${OUT}', marker: '\${M}.csproj', costDescription: rebuild }\n`,
      ),
    ).toEqual([unfilled('project.0.dir'), unfilled('project.0.marker')])
    // A string field no check names is refused too.
    expect(issues(`$schema: '\${S}'\n${HUGGING_FACE}`)).toEqual([unfilled('$schema')])
  })

  test('a glob or marker whose every {a,b} alternative names an entry is accepted', () => {
    expect(
      issues(hfWith("{ path: hub, costDescription: rebuild, glob: '{models,datasets}--*/' }")),
    ).toEqual([])
    expect(issues(hfWith("{ path: hub, costDescription: rebuild, glob: 'a/{,b}' }"))).toEqual([])
    expect(
      issues(
        `${HUGGING_FACE}project:\n  - { dir: obj, marker: '*.{csproj,fsproj}', costDescription: rebuild }\n`,
      ),
    ).toEqual([])
  })

  test('a command option built from {path}, or whose value names no folder, is accepted', () => {
    for (const arg of ["'--cache-dir={path}/x'", '--jobs=2', '.cache']) {
      const command = `[tool, clean, '{path}', ${arg}]`
      expect(
        issues(
          hfWith(`{ path: hub, costDescription: rebuild, command: ${command}, removes: all }`),
        ),
        command,
      ).toEqual([])
    }
  })

  test('a command argument or env value that is a plain word, or built from {path}, is accepted', () => {
    const command =
      "[go, clean, -cache, cache, clean, -rf, --all, .cache, --jobs=2, '{path}/x', '--dir={path}/x']"
    const env =
      "{ GOCACHE: '{path}', GOTOOLCHAIN: local, GO111MODULE: 'off', A: cache, B: .cache, C: --jobs=2, X: '{path}/x', Y: '--dir={path}/x' }"
    expect(
      issues(
        hfWith(
          `{ path: hub, costDescription: rebuild, command: ${command}, env: ${env}, removes: all }`,
        ),
      ),
    ).toEqual([])
  })

  // 800 braces are 4000 characters, under the length limit.
  test.each([11, 800])('a glob or marker with %i {a,b} braces is refused, not a crash', (n) => {
    const glob = '{a,b}'.repeat(n)
    expect(issues(hfWith(`{ path: hub, costDescription: rebuild, glob: '${glob}' }`))).toEqual([
      'line 5: candidates.0.glob: must have no more than 1024 {a,b} alternatives',
    ])
    expect(
      issues(
        `${HUGGING_FACE}project:\n  - { dir: obj, marker: '${glob}', costDescription: rebuild }\n`,
      ),
    ).toEqual(['line 11: project.0.marker: must have no more than 1024 {a,b} alternatives'])
  })

  test('a glob with two wide {a,b} groups is refused before they are expanded', () => {
    // Two groups of 1000 are 4002 characters, under the length limit.
    const group = `{${Array(1000).fill('a').join(',')}}`
    expect(
      issues(hfWith(`{ path: hub, costDescription: rebuild, glob: '${group}${group}' }`)),
    ).toEqual(['line 5: candidates.0.glob: must have no more than 1024 {a,b} alternatives'])
  })

  test('a glob or marker longer than 4096 characters is refused before it is expanded', () => {
    // Ten {a,b} groups are 1024 alternatives, each as long as the glob.
    const glob = `${'{a,b}'.repeat(10)}${'x'.repeat(5000)}`
    expect(issues(hfWith(`{ path: hub, costDescription: rebuild, glob: '${glob}' }`))).toEqual([
      'line 5: candidates.0.glob: must be no longer than 4096 characters',
    ])
    expect(
      issues(
        `${HUGGING_FACE}project:\n  - { dir: obj, marker: '${glob}', costDescription: rebuild }\n`,
      ),
    ).toEqual(['line 11: project.0.marker: must be no longer than 4096 characters'])
  })

  test.each([
    '/home2/bob/.cache',
    '/data/home/bob/.cache',
    '/System/Volumes/Data/Users/bob/.cache',
  ])('a folder below a home folder written out, %s, is accepted', (p) => {
    expect(issues(HUGGING_FACE.replace('~/.cache/huggingface/hub', `'${p}'`))).toEqual([])
  })

  test('a glob may start with ~ when it names an entry, such as ~$*', () => {
    expect(issues(hfWith("{ path: hub, costDescription: rebuild, glob: '~$*' }"))).toEqual([])
  })

  test('the same descriptor as JSON reads the same', () => {
    const json = JSON.stringify(parse(HUGGING_FACE))
    expect(parseDescriptor(json, 'huggingface-hub.json')).toEqual(
      parseDescriptor(HUGGING_FACE, 'huggingface-hub.yaml'),
    )
  })

  test('a JSON descriptor may name the schema in $schema', () => {
    const json = JSON.stringify({ $schema: DESCRIPTOR_SCHEMA_URL, ...parse(HUGGING_FACE) })
    expect(issues(json)).toEqual([])
    expect(jsonSchema(JSON.parse(json))).toBe(true)
  })
})

/** HUGGING_FACE's candidate with `fields` in place of its own. */
const hfWith = (fields: string): string =>
  `descriptor: 1
paths:
  hub: { all: ~/.cache/huggingface/hub }
candidates:
  - ${fields}
`

describe('a bad descriptor names the field path', () => {
  test.each([
    [
      'a version other than 1',
      UV.replace('descriptor: 1', 'descriptor: 2'),
      'line 2: descriptor: must be 1',
    ],
    ['no version', HUGGING_FACE.replace('descriptor: 1\n', ''), 'line 1: descriptor: required'],
    [
      'no paths',
      'descriptor: 1\ncandidates: [{ path: hub, costDescription: rebuild }]\n',
      'line 1: paths: required',
    ],
    ['an unknown top-level field', `${HUGGING_FACE}name: hf\n`, 'line 10: name: unknown field'],
    [
      'an unknown candidate field',
      hfWith('{ path: hub, costDescription: rebuild, idleDays: 30 }'),
      'line 5: candidates.0.idleDays: unknown field',
    ],
    [
      'a candidate naming no folder in paths',
      hfWith('{ path: models, costDescription: rebuild }'),
      'line 5: candidates.0.path: no folder named "models" in paths',
    ],
    [
      'no costDescription',
      hfWith('{ path: hub }'),
      'line 5: candidates.0.costDescription: required',
    ],
    [
      'an unknown costDescription',
      hfWith('{ path: hub, costDescription: cheap }'),
      'line 5: candidates.0.costDescription: Invalid option: expected one of "none"|"re-download"|"rebuild"|"lost"',
    ],
    [
      'idleHours below 0',
      hfWith('{ path: hub, costDescription: rebuild, idleHours: -1 }'),
      'line 5: candidates.0.idleHours: Too small: expected number to be >=0',
    ],
    [
      'idleHours as a duration string',
      hfWith("{ path: hub, costDescription: rebuild, idleHours: '30d' }"),
      'line 5: candidates.0.idleHours: Invalid input: expected number, received string',
    ],
    [
      'a glob that climbs out',
      hfWith("{ path: hub, costDescription: rebuild, glob: '../*/' }"),
      'line 5: candidates.0.glob: must stay inside the path: no .. segment, not absolute',
    ],
    [
      'a glob that names no entry, only the path itself',
      hfWith("{ path: hub, costDescription: rebuild, glob: './' }"),
      'line 5: candidates.0.glob: must name entries under the path, in every {a,b} alternative, such as models--*/',
    ],
    ...['{.,x}', '{x,.}/', '{,x}', '{b,{.,c}}', '{x,{,y}}'].map(
      (glob): [string, string, string] => [
        `a glob with an alternative that names the path itself, ${glob}`,
        hfWith(`{ path: hub, costDescription: rebuild, glob: '${glob}' }`),
        'line 5: candidates.0.glob: must name entries under the path, in every {a,b} alternative, such as models--*/',
      ],
    ),
    ...['{..,x}', '.{.,x}', '{x,a/b}', '{,x}', '{x,{.,y}}'].map(
      (marker): [string, string, string] => [
        `a project marker with an alternative that is not a name, ${marker}`,
        `${HUGGING_FACE}project:\n  - { dir: obj, marker: '${marker}', costDescription: rebuild }\n`,
        'line 11: project.0.marker: must be a file name or glob, not a path',
      ],
    ),
    [
      'maxEntries without a glob',
      hfWith('{ path: hub, costDescription: rebuild, maxEntries: 10 }'),
      'line 5: candidates.0.maxEntries: only with glob',
    ],
    [
      'a command that names no folder (D13)',
      hfWith(
        '{ path: hub, costDescription: rebuild, command: [uv, cache, prune], removes: unused }',
      ),
      'line 5: candidates.0.command: must name the checked folder, as a {path} argument or in env (D13)',
    ],
    [
      'a command argument that climbs above the folder',
      hfWith(
        "{ path: hub, costDescription: rebuild, command: [rm, -rf, '{path}/../..'], removes: all }",
      ),
      'line 5: candidates.0.command: must not have a .. segment in an argument',
    ],
    ...[
      "[rm, -rf, '{path}', /]",
      "[tool, --cache-dir, /var/cache, '{path}']",
      "[tool, clean, '{path}', 'C:\\x']",
      "[tool, clean, '{path}', '\\\\server\\share']",
      // An option's value after `=`, as the `..` rule reads it.
      "[tool, clean, '{path}', '--cache-dir=/']",
      "[tool, clean, '{path}', '--dir=C:\\x']",
    ].map((command): [string, string, string] => [
      `a command argument that is an absolute path not built from {path}, ${command}`,
      hfWith(`{ path: hub, costDescription: rebuild, command: ${command}, removes: all }`),
      'line 5: candidates.0.command: must not have an absolute path as an argument, unless it is built from {path}',
    ]),
    // The command runs from the home folder, so `.` is the home folder.
    ...[
      "[rm, -rf, '{path}', .]",
      "[rm, -rf, '{path}', ./x]",
      "[rm, -rf, '{path}', '.\\x']",
      "[rm, -rf, '{path}', '~']",
      "[rm, -rf, '{path}', '~/x']",
      "[rm, -rf, '{path}', '~\\x']",
      "[tool, clean, '{path}', '--dir=.']",
      "[tool, clean, '{path}', '--dir=./x']",
      "[tool, clean, '{path}', '--dir=~']",
      "[tool, clean, '{path}', '--dir=~/x']",
    ].map((command): [string, string, string] => [
      `a command argument that is a relative or ~ path not built from {path}, ${command}`,
      hfWith(`{ path: hub, costDescription: rebuild, command: ${command}, removes: all }`),
      'line 5: candidates.0.command: must not have a relative or ~ path as an argument, unless it is built from {path}',
    ]),
    ...['/', '/var/cache', 'C:\\x', '--dir=/'].map((value): [string, string, string] => [
      `an env value that is an absolute path not built from {path}, ${value}`,
      hfWith(
        `{ path: hub, costDescription: rebuild, command: [go, clean, -cache], env: { GOCACHE: '${value}', GOMODCACHE: '{path}' }, removes: all }`,
      ),
      'line 5: candidates.0.env: must not have an absolute path as a value, unless it is built from {path}',
    ]),
    ...['.', './x', '.\\x', '~', '~/x', '~\\x', '--dir=.', '--dir=./x', '--dir=~', '--dir=~/x'].map(
      (value): [string, string, string] => [
        `an env value that is a relative or ~ path not built from {path}, ${value}`,
        hfWith(
          `{ path: hub, costDescription: rebuild, command: [go, clean, -cache], env: { GOCACHE: '${value}', GOMODCACHE: '{path}' }, removes: all }`,
        ),
        'line 5: candidates.0.env: must not have a relative or ~ path as a value, unless it is built from {path}',
      ],
    ),
    // A folder in a relative path is read from the home folder too, as `~/Library/Caches`.
    ...[
      "[rm, -rf, '{path}', Library/Caches]",
      "[rm, -rf, '{path}', x/.]",
      "[rm, -rf, '{path}', 'a\\b']",
      "[tool, clean, '{path}', '--dir=dev/x']",
      "[tool, clean, '{path}', 'https://proxy.golang.org']",
      "[tool, clean, '{path}', '--url=https://x/']",
    ].map((command): [string, string, string] => [
      `a command argument that is a relative path with a folder in it, ${command}`,
      hfWith(`{ path: hub, costDescription: rebuild, command: ${command}, removes: all }`),
      'line 5: candidates.0.command: must not have a relative path with a folder in it as an argument, unless it is built from {path}',
    ]),
    ...['Library/Caches', 'x/.', 'a\\b', '--dir=dev/x', 'unix:///run/podman.sock'].map(
      (value): [string, string, string] => [
        `an env value that is a relative path with a folder in it, ${value}`,
        hfWith(
          `{ path: hub, costDescription: rebuild, command: [go, clean, -cache], env: { GOCACHE: '${value}', GOMODCACHE: '{path}' }, removes: all }`,
        ),
        'line 5: candidates.0.env: must not have a relative path with a folder in it as a value, unless it is built from {path}',
      ],
    ),
    [
      'a command option whose value climbs above the folder',
      hfWith(
        "{ path: hub, costDescription: rebuild, command: [tool, clean, '{path}', '--dir=..'], removes: all }",
      ),
      'line 5: candidates.0.command: must not have a .. segment in an argument',
    ],
    [
      'an env value whose option climbs above the folder',
      hfWith(
        "{ path: hub, costDescription: rebuild, command: [uv, cache, prune, '{path}'], env: { UV_ARGS: '--dir=../x' }, removes: unused }",
      ),
      'line 5: candidates.0.env: must not have a .. segment in a value',
    ],
    [
      'an env value that climbs above the folder',
      hfWith(
        "{ path: hub, costDescription: rebuild, command: [uv, cache, prune], env: { UV_CACHE_DIR: '{path}/..' }, removes: unused }",
      ),
      'line 5: candidates.0.env: must not have a .. segment in a value',
    ],
    [
      'a command with no removes',
      hfWith("{ path: hub, costDescription: rebuild, command: [uv, cache, prune, '{path}'] }"),
      'line 5: candidates.0.removes: required with command: unused, old or all',
    ],
    [
      'a command with a glob',
      hfWith(
        "{ path: hub, costDescription: rebuild, glob: '*/', command: [rm, '{path}'], removes: all }",
      ),
      "line 5: candidates.0.glob: can't be combined with command",
    ],
    [
      'a command whose program is a path',
      hfWith("{ path: hub, costDescription: rebuild, command: [/bin/rm, '{path}'], removes: all }"),
      'line 5: candidates.0.command: the program must be a name on PATH, not a path',
    ],
    [
      'removes without a command',
      hfWith('{ path: hub, costDescription: rebuild, removes: all }'),
      'line 5: candidates.0.removes: only with command',
    ],
    [
      'env without a command',
      hfWith("{ path: hub, costDescription: rebuild, env: { HF_HOME: '{path}' } }"),
      'line 5: candidates.0.env: only with command',
    ],
    [
      'minVersion without a command',
      hfWith('{ path: hub, costDescription: rebuild, minVersion: 1.4.4 }'),
      'line 5: candidates.0.minVersion: only with command',
    ],
    [
      'a minVersion that is not x.y.z',
      hfWith(
        "{ path: hub, costDescription: rebuild, command: [uv, cache, prune, '{path}'], removes: old, minVersion: '1.4' }",
      ),
      'line 5: candidates.0.minVersion: must be a version such as 1.4.4',
    ],
    [
      'a relative folder',
      HUGGING_FACE.replace('~/.cache/huggingface/hub', '.cache/huggingface/hub'),
      'line 4: paths.hub.all: must start with ~/, be absolute, or start with a ${VAR}',
    ],
    [
      'a folder that climbs out',
      HUGGING_FACE.replace('~/.cache/huggingface/hub', '~/.cache/../..'),
      'line 4: paths.hub.all: must not have a .. segment',
    ],
    [
      'the home folder itself, which YAML reads as null',
      HUGGING_FACE.replace('~/.cache/huggingface/hub', '~'),
      'line 4: paths.hub.all: Invalid input: expected string, received null',
    ],
    ...['~/', '~/.', '~//', '/', '/.', 'C:\\'].map((root): [string, string, string] => [
      `${root} alone, which would make the whole of it a root`,
      HUGGING_FACE.replace('~/.cache/huggingface/hub', `'${root}'`),
      'line 4: paths.hub.all: must name a folder below the home folder or a root, not the home folder or a root itself',
    ]),
    ...[
      '/home/alice',
      '/Users/alice/',
      '/root',
      'C:\\Users\\alice',
      '/home/alice/.',
      '//home/alice',
      '/home//alice',
      'C:/Users//alice',
      '/home/./alice',
      '/Users\\alice',
      '/var\\root',
      '/var/root',
      '/private/var/root/',
      '/var/home/alice',
      '/usr/home/alice',
      '/export/home/alice/',
      '/mnt/c/Users/alice',
      '/System/Volumes/Data/Users/bob',
      '/System/Volumes/Data/private/var/root',
      '/home2/bob',
      '/data/home/bob',
    ].map((home): [string, string, string] => [
      `a home folder written out, ${home}`,
      HUGGING_FACE.replace('~/.cache/huggingface/hub', `'${home}'`),
      'line 4: paths.hub.all: must name a folder below a home folder, not a home folder itself',
    ]),
    ...[
      '{..,x}/*',
      '{/etc,x}',
      'a/{x,~/y}',
      '{x,C:/y}',
      '.{.,x}/*',
      '{.,x}./*',
      'a/.{.,x}',
      '{,x}/etc',
      '{,x}~/y',
      '{C,x}:/y',
    ].map((glob): [string, string, string] => [
      `a glob with an alternative that leaves the path, ${glob}`,
      hfWith(`{ path: hub, costDescription: rebuild, glob: '${glob}' }`),
      'line 5: candidates.0.glob: must stay inside the path: no .. segment, not absolute',
    ]),
    [
      'a numeric unknown key names its own line',
      `${HUGGING_FACE}1: x\n`,
      'line 10: 1: unknown field',
    ],
    [
      'a detect onPath that is a path',
      UV.replace('{ onPath: uv }', '{ onPath: /usr/local/bin/uv }'),
      'line 5: detect.any.0.onPath: the program must be a name on PATH, not a path',
    ],
    ...['C:evil.exe', '.', '..'].map((program): [string, string, string] => [
      `a detect onPath that is not a program name, ${program}`,
      UV.replace('{ onPath: uv }', `{ onPath: '${program}' }`),
      'line 5: detect.any.0.onPath: the program must be a name on PATH, not a path',
    ]),
    // A command's .. is refused as a .. segment too.
    ...['C:evil.exe', '.'].map((program): [string, string, string] => [
      `a command whose program is not a name, ${program}`,
      hfWith(
        `{ path: hub, costDescription: rebuild, command: ['${program}', '{path}'], removes: all }`,
      ),
      'line 5: candidates.0.command: the program must be a name on PATH, not a path',
    ]),
    [
      'a glob that starts at the home folder',
      hfWith("{ path: hub, costDescription: rebuild, glob: '~/x' }"),
      'line 5: candidates.0.glob: must stay inside the path: no .. segment, not absolute',
    ],
    [
      'all beside a per-OS folder',
      HUGGING_FACE.replace('{ all: ~/.cache/huggingface/hub }', '{ all: ~/a, macos: ~/b }'),
      'line 4: paths.hub: set all or per-OS folders, not both',
    ],
    [
      'an unknown OS',
      HUGGING_FACE.replace('{ all: ~/.cache/huggingface/hub }', '{ linux: ~/a, darwin: ~/b }'),
      'line 4: paths.hub.darwin: unknown field',
    ],
    [
      'detect naming no folder in paths',
      UV.replace('{ exists: cache }', '{ exists: store }'),
      'line 5: detect.any.1.exists: no folder named "store" in paths',
    ],
    [
      'detect with both any and all',
      UV.replace(
        'any: [{ onPath: uv }, { exists: cache }]',
        '{ any: [{ onPath: uv }], all: [{ onPath: uv }] }',
      ),
      'line 4: detect: set one of any or all',
    ],
    [
      'a detect condition with two tests',
      UV.replace('{ onPath: uv }', '{ onPath: uv, exists: cache }'),
      'line 5: detect.any.0: set one of onPath or exists',
    ],
    ...['~/.cache/uv/', '~/.cache/uv/.'].map((lock): [string, string, string] => [
      `a lock that is a folder, ${lock}`,
      UV.replace('processes: [uv]', `locks: ['${lock}']`),
      'line 14: inUse.locks.0: must be a file, not a folder',
    ]),
    ...['PATH', 'Path', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'BASH_ENV'].map(
      (name): [string, string, string] => [
        `an env entry that redirects the program, ${name}`,
        hfWith(
          `{ path: hub, costDescription: rebuild, command: [rm, -rf, x], env: { ${name}: '{path}' }, removes: all }`,
        ),
        `line 5: candidates.0.env.${name}: must not change which program runs or what it loads`,
      ],
    ),
    [
      'a project dir that is a path',
      `${HUGGING_FACE}project:\n  - { dir: build/obj, marker: '*.csproj', costDescription: rebuild }\n`,
      'line 11: project.0.dir: must be a folder name, not a path',
    ],
    [
      'a store that is not a slug',
      HUGGING_FACE.replace('huggingface-hub', 'Hugging Face Hub'),
      'line 2: store: must be a corpus slug, such as huggingface-hub',
    ],
    [
      'a top level that is a list',
      '- descriptor: 1\n',
      'line 1: (top): Invalid input: expected object, received array',
    ],
    [
      'a path using an undeclared variable',
      PIP_PER_OS.replace('~/.cache/pip', "'${PIP_CACHE_DIR}'"),
      'line 3: paths.cache.linux: no variable ${PIP_CACHE_DIR}: declare it in vars',
    ],
    [
      'a variable written without braces',
      PIP_PER_OS.replace('~/.cache/pip', "'${XDG_CACHE_HOME/pip'"),
      'line 3: paths.cache.linux: write a variable as ${NAME}',
    ],
    [
      'a value using an undeclared variable',
      PNPM.replace('${XDG_DATA_HOME}/pnpm/store', '${DATA}/pnpm/store'),
      'line 6: vars.STORE.1.value.linux: no variable ${DATA}: declare it in vars',
    ],
    [
      'a file source using an undeclared variable',
      PNPM.replace('- command: [pnpm, store, path]', "- { file: '${RC}/pnpm.yaml', key: store }"),
      'line 5: vars.STORE.0.file: no variable ${RC}: declare it in vars',
    ],
    [
      'a lock using an undeclared variable',
      PNPM.replace('processes: [pnpm]', "locks: ['${LOCKS}/pnpm.lock']"),
      'line 15: inUse.locks.0: no variable ${LOCKS}: declare it in vars',
    ],
    [
      'a built-in declared again',
      PNPM.replace('  STORE:', '  XDG_DATA_HOME:\n    - env: DATA\n  STORE:'),
      'line 4: vars.XDG_DATA_HOME: XDG_DATA_HOME is built in; use it without declaring it',
    ],
    [
      'a variable that refers to itself',
      PNPM.replace('${XDG_DATA_HOME}/pnpm/store', '${STORE}/v10'),
      'line 4: vars.STORE: STORE refers back to itself: STORE -> STORE',
    ],
    [
      'a value that climbs out',
      GO.replace('- value: ~/go', "- value: '${HOME}/../go'"),
      'line 8: vars.GOPATH.1.value: must not have a .. segment',
    ],
    [
      'a file source that is not TOML, JSON or YAML',
      PNPM.replace('- command: [pnpm, store, path]', '- { file: ~/.npmrc, key: store-dir }'),
      'line 5: vars.STORE.0.file: must be a .toml, .json, .yaml, .yml file',
    ],
    [
      'a relative value',
      GO.replace('- value: ~/go', '- value: go'),
      'line 8: vars.GOPATH.1.value: must start with ~/, be absolute, or start with a ${VAR}',
    ],
    [
      'a command source whose program is a path',
      PNPM.replace('[pnpm, store, path]', '[/usr/bin/pnpm, store, path]'),
      'line 5: vars.STORE.0.command: the program must be a name on PATH, not a path',
    ],
    [
      "a variable in a candidate's command",
      PNPM.replace("'{path}']", "'{path}', '${STORE}']"),
      'line 12: candidates.0.command.5: ${ is not filled here: variables are filled only in paths, vars and locks',
    ],
    [
      "a variable in a candidate's env",
      PNPM.replace("'{path}']", "'{path}']\n    env: { CACHE: '${XDG_CACHE_HOME}/x' }"),
      'line 13: candidates.0.env.CACHE: ${ is not filled here: variables are filled only in paths, vars and locks',
    ],
  ])('%s', (_, text, issue) => {
    expect(issues(text)).toEqual([issue])
  })

  test('a cycle through several variables is named once, with its chain', () => {
    const text = GO.replace('- value: ~/go', "- value: '${GOMODCACHE}/go'")
    expect(issues(text)).toEqual([
      'line 6: vars.GOPATH: GOPATH refers back to itself: GOPATH -> GOMODCACHE -> GOPATH',
    ])
  })

  test("the variables' problems are listed beside a type error", () => {
    const typeError = (text: string) =>
      text.replace('removes: unused', 'removes: unused\n    idleHours: x')
    expect(
      issues(typeError(PNPM.replace('${XDG_DATA_HOME}/pnpm/store', '${DATA}/pnpm/store'))),
    ).toEqual([
      'line 14: candidates.0.idleHours: Invalid input: expected number, received string',
      'line 6: vars.STORE.1.value.linux: no variable ${DATA}: declare it in vars',
    ])
    expect(issues(typeError(PNPM.replace('${XDG_DATA_HOME}/pnpm/store', '${STORE}/v10')))).toEqual([
      'line 14: candidates.0.idleHours: Invalid input: expected number, received string',
      'line 4: vars.STORE: STORE refers back to itself: STORE -> STORE',
    ])
  })

  test('a variable name that is no environment variable name leaves its uses undeclared', () => {
    expect(issues(PNPM.replace('  STORE:', '  pnpm-store:'))).toEqual([
      'line 4: vars.pnpm-store: Invalid key in record',
      'line 8: paths.store.all: no variable ${STORE}: declare it in vars',
    ])
  })

  test('${HOME} alone is a home folder too', () => {
    expect(issues(HUGGING_FACE.replace('~/.cache/huggingface/hub', "'${HOME}'"))).toEqual([
      'line 4: paths.hub.all: must name a folder below a home folder, not a home folder itself',
    ])
  })

  test("detect's problems are listed beside a type error", () => {
    expect(issues(UV.replace('{ onPath: uv }', '{ onPath: 5, exists: cache }'))).toEqual([
      'line 5: detect.any.0.onPath: Invalid input: expected string, received number',
      'line 5: detect.any.0: set one of onPath or exists',
    ])
    expect(
      issues(
        UV.replace(
          'any: [{ onPath: uv }, { exists: cache }]',
          '{ any: [{ onPath: 5 }], all: [{ onPath: uv }] }',
        ),
      ),
    ).toEqual([
      'line 5: detect.any.0.onPath: Invalid input: expected string, received number',
      'line 4: detect: set one of any or all',
    ])
  })

  test('every problem is listed, not only the first', () => {
    expect(issues(hfWith('{ path: models, costDescription: rebuild }\n  - { path: hub }'))).toEqual(
      [
        'line 6: candidates.1.costDescription: required',
        'line 5: candidates.0.path: no folder named "models" in paths',
      ],
    )
    // The candidate's and the paths entry's own cross-field checks, beside a type error.
    expect(
      issues(hfWith('{ path: hub, costDescription: rebuild, command: [uv, prune], idleHours: x }')),
    ).toEqual([
      'line 5: candidates.0.idleHours: Invalid input: expected number, received string',
      'line 5: candidates.0.removes: required with command: unused, old or all',
      'line 5: candidates.0.command: must name the checked folder, as a {path} argument or in env (D13)',
    ])
    expect(
      issues(HUGGING_FACE.replace('{ all: ~/.cache/huggingface/hub }', '{ all: ~/a, linux: 1 }')),
    ).toEqual([
      'line 4: paths.hub.linux: Invalid input: expected string, received number',
      'line 4: paths.hub: set all or per-OS folders, not both',
    ])
    expect(
      issues(
        hfWith(
          '{ path: models, costDescription: rebuild }\n  - { path: blobs, costDescription: rebuild }',
        ),
      ),
    ).toEqual([
      'line 5: candidates.0.path: no folder named "models" in paths',
      'line 6: candidates.1.path: no folder named "blobs" in paths',
    ])
  })

  test('descriptorIssues gives the same paths, without lines', () => {
    expect(descriptorIssues(parse(hfWith('{ path: models, costDescription: rebuild }')))).toEqual([
      'candidates.0.path: no folder named "models" in paths',
    ])
    expect(descriptorIssues(parse(HUGGING_FACE))).toEqual([])
  })

  test('the shipped JSON Schema refuses the shape errors too, at the same path', () => {
    const bad: [string, string][] = [
      [UV.replace('descriptor: 1', 'descriptor: 2'), '/descriptor'],
      [hfWith('{ path: hub, costDescription: cheap }'), '/candidates/0/costDescription'],
      [hfWith("{ path: hub, costDescription: rebuild, command: [rm, '{path}'] }"), '/candidates/0'],
      [
        hfWith(
          "{ path: hub, costDescription: rebuild, glob: '*/', command: [rm, '{path}'], removes: all }",
        ),
        '/candidates/0',
      ],
      [
        HUGGING_FACE.replace('{ all: ~/.cache/huggingface/hub }', '{ all: ~/a, macos: ~/b }'),
        '/paths/hub',
      ],
      [HUGGING_FACE.replace('~/.cache/huggingface/hub', '.cache/hub'), '/paths/hub/all'],
    ]
    for (const [text, path] of bad) {
      expect(jsonSchema(parse(text)), text).toBe(false)
      expect(jsonSchema.errors?.map((e) => e.instancePath)).toContain(path)
    }
  })
})

describe('none is only for a prune', () => {
  const PRUNE = "command: [uv, cache, prune, --cache-dir, '{path}']"
  const UNUSED = UV.replace('costDescription: re-download', 'costDescription: none')
  const NOT_A_PRUNE = 'none is only for a prune: a command with removes: unused'

  test('a command with removes: unused may say none, in zod and in the JSON Schema', () => {
    expect(issues(UNUSED)).toEqual([])
    expect(jsonSchema(parse(UNUSED)), JSON.stringify(jsonSchema.errors)).toBe(true)
  })

  test.each([
    ['a plain folder', hfWith('{ path: hub, costDescription: none }'), 'line 5'],
    ['a wipe', hfWith(`{ path: hub, costDescription: none, ${PRUNE}, removes: all }`), 'line 5'],
    [
      'a prune by age',
      hfWith(`{ path: hub, costDescription: none, ${PRUNE}, removes: old }`),
      'line 5',
    ],
    ['a glob', hfWith("{ path: hub, glob: 'models--*/', costDescription: none }"), 'line 5'],
  ])('anything else that says none is refused: %s', (_, text, line) => {
    expect(issues(text)).toEqual([`${line}: candidates.0.costDescription: ${NOT_A_PRUNE}`])
    expect(jsonSchema(parse(text)), text).toBe(false)
  })

  test('a build folder may not say none', () => {
    const text = `${HUGGING_FACE}project:\n  - { dir: obj, marker: '*.csproj', costDescription: none }\n`
    expect(issues(text)).toEqual([
      expect.stringMatching(new RegExp(`project\\.0\\.costDescription: ${NOT_A_PRUNE}$`)),
    ])
    expect(jsonSchema(parse(text))).toBe(false)
    expect(jsonSchema.errors?.map((e) => e.instancePath)).toContain('/project/0/costDescription')
  })
})

describe('the predicates a script may use take what the schema takes', () => {
  const base = {
    descriptor: 1,
    paths: { a: { all: '~/a' } },
    candidates: [{ path: 'a', costDescription: 'rebuild' }],
  }
  const accepts = (more: Record<string, unknown>) =>
    descriptorIssues({ ...base, ...more }).length === 0
  const FOLDERS = [
    '~/a',
    '~/a/',
    '/var/a',
    'C:\\a',
    '~',
    '~/',
    '/',
    '~/..',
    '~/a/../b',
    'a/b',
    '/home/me',
    '/home2/bob/.cache',
    '/System/Volumes/Data/Users/bob/.cache',
    '',
  ]
  const NAMES = ['a', 'cache-a_1', '1a', 'a b', '', '.', '..', 'a/b', 'a\\b', '.venv']

  test.each(FOLDERS)('folder and lock %j', (p) => {
    expect(isFolder(p)).toBe(accepts({ paths: { ...base.paths, b: { all: p } } }))
    expect(isLock(p)).toBe(accepts({ inUse: { locks: [p] } }))
  })

  test.each(NAMES)('paths name and entry name %j', (n) => {
    expect(isPathsName(n)).toBe(accepts({ paths: { ...base.paths, [n]: { all: '~/b' } } }))
    expect(isEntryName(n)).toBe(
      accepts({ project: [{ dir: n, marker: 'm', costDescription: 'rebuild' }] }),
    )
  })
})

describe('the YAML reader', () => {
  test('a YAML syntax error names its line', () => {
    expect(issues('descriptor: 1\npaths: { hub: [\n')).toEqual([
      expect.stringMatching(/^line \d+: /),
    ])
  })

  test('a key given twice is an error, not the last one winning', () => {
    expect(issues(`${HUGGING_FACE}descriptor: 1\n`)).toEqual([
      expect.stringMatching(/^line 10: .*unique/i),
    ])
  })

  test('too many aliases expanded is a DescriptorError, not a crash', () => {
    const lines = ['a: &a [x, x, x, x, x, x, x, x, x, x]']
    for (let i = 1; i < 8; i++) {
      const prev = String.fromCharCode(96 + i)
      const next = String.fromCharCode(97 + i)
      lines.push(`${next}: &${next} [${Array(10).fill(`*${prev}`).join(', ')}]`)
    }
    expect(issues(`${lines.join('\n')}\n`)).toEqual([expect.stringMatching(/^\(top\): .*alias/i)])
  })

  test('the error names the file and every issue', () => {
    expect(() => parseDescriptor(hfWith('{ path: hub, glob: 1 }'), 'hf.yaml')).toThrow(
      'bad descriptor hf.yaml: line 5: candidates.0.glob: Invalid input: expected string, received number; line 5: candidates.0.costDescription: required',
    )
  })

  test('readDescriptor reads a file, and names one it cannot read', () => {
    const dir = tempHome('hc-descriptor-')
    try {
      const file = join(dir.home, 'uv.yaml')
      writeFileSync(file, UV)
      expect(readDescriptor(file)).toEqual(parseDescriptor(UV, file))
      const missing = join(dir.home, 'gone.yaml')
      expect(() => readDescriptor(missing)).toThrow(`bad descriptor ${missing}: cannot read:`)
    } finally {
      dir.cleanup()
    }
  })
})

describe('the shipped JSON Schema', () => {
  test('schemas/descriptor-1.json is what write-descriptor-schema writes', () => {
    const stale = 'stale: run `pnpm run write:descriptor-schema` and commit the result'
    expect(shippedText, stale).toBe(descriptorSchemaText())
  })

  test('write-descriptor-schema writes it from a checkout under a symlink too', () => {
    const dir = tempHome('hc-descriptor-')
    try {
      // A copy, so the run writes to the temp folder and not to this checkout.
      const real = join(dir.home, 'real')
      const pkg = fileURLToPath(new URL('..', import.meta.url))
      for (const part of ['package.json', 'scripts', 'src'])
        cpSync(join(pkg, part), join(real, part), { recursive: true })
      symlinkSync(join(pkg, 'node_modules'), join(real, 'node_modules'))
      mkdirSync(join(real, 'schemas'))
      symlinkSync(real, join(dir.home, 'link'))
      execFileSync(process.execPath, [
        join(dir.home, 'link', 'scripts', 'write-descriptor-schema.ts'),
      ])
      expect(readFileSync(join(real, 'schemas', 'descriptor-1.json'), 'utf8')).toBe(
        descriptorSchemaText(),
      )
    } finally {
      dir.cleanup()
    }
  })

  test('its $id is the URL the README names, on no release', () => {
    expect(DESCRIPTOR_SCHEMA_URL).toBe(
      'https://unpkg.com/@osdlc/workstation-cleaner/schemas/descriptor-1.json',
    )
    expect(descriptorJsonSchema()['$id']).toBe(DESCRIPTOR_SCHEMA_URL)
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
    expect(readme).toContain(`$schema=${DESCRIPTOR_SCHEMA_URL}`)
  })

  test('the package ships it, and exports it', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      files: string[]
      exports: Record<string, unknown>
    }
    expect(pkg.files).toContain('schemas/')
    expect(pkg.exports['./schemas/descriptor-1.json']).toBe('./schemas/descriptor-1.json')
  })
})
