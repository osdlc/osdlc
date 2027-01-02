/**
 * The `osdlc-config` command: check a project's files, convert an older
 * `sdlc.yaml`, and print a JSON Schema. `bin/osdlc-config.js` imports this
 * file's build.
 */

import { existsSync } from 'node:fs'

import { applyConversion, planConversion } from './convert.ts'
import { PORTFOLIO_FILE, findProjectRoot, loadPortfolio, loadProject } from './load.ts'
import { ConfigProblemsError } from './problems.ts'
import { portfolioJsonSchema, projectJsonSchema } from './schemas.ts'

const USAGE = `Usage:
  osdlc-config check [dir]              check osdlc/project.yaml and osdlc/portfolio.yaml
  osdlc-config convert [dir] [--write]  turn sdlc/sdlc.yaml into osdlc/project.yaml
  osdlc-config schema project|portfolio print a file's JSON Schema
`

/**
 * Run the command with `argv` (without the node and script paths). Returns
 * the exit code: 0, 2 for a usage error, 14 for a file with problems, and 1
 * for a conversion that cannot be applied.
 * @experimental
 */
export function main(
  argv: readonly string[],
  out: (text: string) => void = (text) => process.stdout.write(text),
  err: (text: string) => void = (text) => process.stderr.write(text),
): number {
  const [command, ...rest] = argv
  const flags = rest.filter((a) => a.startsWith('--'))
  const [first, ...more] = rest.filter((a) => !a.startsWith('--'))
  if (more.length > 0) {
    err(USAGE)
    return 2
  }
  if (
    command === 'schema' &&
    flags.length === 0 &&
    (first === 'project' || first === 'portfolio')
  ) {
    const schema = first === 'project' ? projectJsonSchema() : portfolioJsonSchema()
    out(`${JSON.stringify(schema, null, 2)}\n`)
    return 0
  }
  if (command === 'check' && flags.length === 0) {
    const root = findProjectRoot(first ?? process.cwd()) ?? first ?? process.cwd()
    try {
      const loaded = loadProject(root, { env: {} })
      const state = existsSync(loaded.files.project) ? 'ok' : 'not there, so every default applies'
      out(`${loaded.files.project}: ${state} (slug ${loaded.project.slug ?? 'unset'})\n`)
      for (const key of loaded.unknownKeys) out(`  note: no section known here owns \`${key}\`\n`)
      if (loadPortfolio(root) !== null) out(`${root}/${PORTFOLIO_FILE}: ok\n`)
      return 0
    } catch (e) {
      if (!(e instanceof ConfigProblemsError)) throw e
      err(`${e.message}\n`)
      return e.exitCode
    }
  }
  if (command === 'convert' && flags.every((f) => f === '--write')) {
    const plan = planConversion(first ?? process.cwd())
    out(`${plan.write.path}:\n${plan.write.text.replace(/^/gm, '  ')}\n`)
    if (plan.move !== null) out(`move ${plan.move.from}\n  to ${plan.move.to}\n`)
    for (const line of plan.ignore) out(`add to .gitignore: ${line}\n`)
    if (plan.notCarried.length > 0) out('not carried over, with the owner of each:\n')
    for (const n of plan.notCarried) out(`  ${n.key}: ${n.owner} (${n.home})\n`)
    if (plan.blockers.length > 0) {
      for (const blocker of plan.blockers) err(`cannot convert: ${blocker}\n`)
      return 1
    }
    if (flags.includes('--write')) {
      try {
        applyConversion(plan)
      } catch (e) {
        err(`cannot convert: ${(e as Error).message}\n`)
        return 1
      }
      out(`written. ${plan.from} is left in place until its other settings have moved.\n`)
    } else out('nothing written. Run again with --write to apply.\n')
    return 0
  }
  err(USAGE)
  return 2
}
