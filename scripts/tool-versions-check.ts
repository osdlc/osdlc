// Checks that the tool versions in mise.toml agree with the files that have to
// repeat them, and that no file under .github/ gives Node, Bun, Python or Go a
// literal version of its own.
//
//   node scripts/tool-versions-check.ts    # exits 1 and lists the problems
//
// rustup reads packages/rust/rust-toolchain.toml, pnpm reads `packageManager`
// in package.json, and the release-plz action takes its version from the
// workflow. None of them reads mise.toml, so those versions exist twice.
//
// Build the package checks first (`pnpm run build:tooling`): the TOML parser
// is theirs.
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { shapeRs } from '@osdlc/package-checks'

/** The files the check reads, by path from the repository root. */
export type Files = Record<string, string>

const MISE = 'mise.toml'
const LOCK = 'mise.lock'
const RUST = 'packages/rust/rust-toolchain.toml'
const MANIFESTS = ['package.json', 'site/package.json']
const RELEASE_PLZ = '.github/workflows/release-plz.yml'
const TS_CI = '.github/workflows/ts-packages-ci.yml'

/**
 * Workflows that install Node without mise, and why. The Node they type must
 * still be the one in mise.toml.
 */
export const TYPES_NODE: Record<string, string> = {
  '.github/workflows/test.yml': 'sksizer/dev generates it',
  '.github/workflows/ts-packages-release.yml':
    'other repositories call it to publish, and have no mise.toml of ours',
}

/** Whether the exact `version` is one that `request` ("24", "0.9", "1.98.0") allows. */
const allows = (request: string, version: string): boolean =>
  version === request || version.startsWith(`${request}.`)

const sorted = (list: string[]): string => list.toSorted().join(', ')

/** Every disagreement between the files, empty when there is none. */
export function toolVersionProblems(files: Files): string[] {
  const problems: string[] = []
  const read = (path: string): string => {
    const text = files[path]
    if (text === undefined) problems.push(`${path} is missing`)
    return text ?? ''
  }
  const tools: Record<string, string | { version: string; components?: string }> =
    shapeRs.parseToml(read(MISE)).tools ?? {}
  const pin = (name: string): string => {
    const tool = tools[name]
    const version = typeof tool === 'string' ? tool : tool?.version
    if (version === undefined) problems.push(`${MISE} has no ${name}`)
    return version ?? ''
  }

  const toolchain = shapeRs.parseToml(read(RUST)).toolchain ?? {}
  if (toolchain.channel !== pin('rust'))
    problems.push(`${MISE} has rust ${pin('rust')}, ${RUST} has ${toolchain.channel}`)
  const rust = tools['rust']
  const components = typeof rust === 'object' ? (rust.components ?? '').split(',') : []
  if (sorted(components) !== sorted(toolchain.components ?? []))
    problems.push(
      `${MISE} has the rust components ${sorted(components)}, ${RUST} has ${sorted(toolchain.components ?? [])}`,
    )

  for (const path of MANIFESTS) {
    const manager = (JSON.parse(read(path) || '{}') as { packageManager?: string }).packageManager
    // A hash may follow the version: `pnpm@10.34.5+sha512.…`.
    if (manager?.split('+')[0] !== `pnpm@${pin('pnpm')}`)
      problems.push(`${MISE} has pnpm ${pin('pnpm')}, packageManager in ${path} is ${manager}`)
  }

  const releasePlz = /^ {2}RELEASE_PLZ_VERSION: (.*)$/m.exec(read(RELEASE_PLZ))?.[1]
  if (releasePlz !== pin('release-plz'))
    problems.push(
      `${MISE} has release-plz ${pin('release-plz')}, RELEASE_PLZ_VERSION in ${RELEASE_PLZ} is ${releasePlz}`,
    )

  // Callers of the reusable workflow, packages-ci.yml here, take this default.
  const mainNode = /^ {6}main-node:\n(?: {8}.*\n)*? {8}default: '([^']*)'/m.exec(read(TS_CI))?.[1]
  if (mainNode !== pin('node'))
    problems.push(`${MISE} has node ${pin('node')}, main-node in ${TS_CI} defaults to ${mainNode}`)

  const locked = (shapeRs.parseToml(read(LOCK)).tools ?? {}) as Record<
    string,
    { version: string }[]
  >
  for (const name of Object.keys(tools)) {
    const versions = (locked[name] ?? []).map((entry) => entry.version)
    if (!versions.some((version) => allows(pin(name), version)))
      problems.push(
        `${LOCK} has ${name} ${versions.join(', ') || '(nothing)'}, ${MISE} asks for ${pin(name)}; run \`mise lock\``,
      )
  }
  for (const name of Object.keys(locked)) {
    if (!(name in tools)) problems.push(`${LOCK} has ${name}, which is not in ${MISE}`)
  }

  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith('.github/')) continue
    for (const [i, line] of text.split('\n').entries()) {
      const at = `${path}:${i + 1}`
      const typed = /^\s*(node|bun|python|go)-version: *['"]?(\d[\w.]*)/.exec(line)
      if (typed !== null) {
        if (typed[1] !== 'node' || !(path in TYPES_NODE))
          problems.push(`${at} types a ${typed[1]} version; use ./.github/actions/mise-tools`)
        else if (typed[2] !== pin('node'))
          problems.push(
            `${at} has Node ${typed[2]}, ${MISE} has ${pin('node')} (typed there because ${TYPES_NODE[path]})`,
          )
      }
      if (/^\s*(?:- )?uses: taiki-e\/install-action@/.test(line))
        problems.push(`${at} installs a tool by hand; use ./.github/actions/mise-tools`)
    }
  }
  return [...new Set(problems)]
}

/** Reads the files the check needs from the repository at `root`. */
export function readFiles(root: string): Files {
  const workflows = globSync('.github/{workflows,actions}/**/*.yml', { cwd: root })
  const paths = [MISE, LOCK, RUST, ...MANIFESTS, ...workflows.map((p) => p.replaceAll('\\', '/'))]
  return Object.fromEntries(paths.map((path) => [path, readFileSync(join(root, path), 'utf8')]))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = toolVersionProblems(readFiles(join(import.meta.dirname, '..')))
  for (const problem of problems) console.error(problem)
  if (problems.length === 0) console.log('The tool versions agree.')
  else process.exitCode = 1
}
