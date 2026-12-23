import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import { toAdf } from './adf.ts'

export const USAGE = `Usage: markdown-jira [<in.md>] [-o <out>]

Reads markdown from <in.md>, or stdin when no file is given, and writes Atlassian Document Format
JSON, for Jira Cloud's REST API v3, to <out>, or stdout. HTML comments, such as machine footers,
and other HTML blocks are dropped.`

/** The process edges `main` touches, so a test can run it in-process. */
export interface Io {
  readFile: (path: string | 0) => string
  writeFile: (path: string, text: string) => void
  stdout: (text: string) => void
  stderr: (text: string) => void
}

const nodeIo: Io = {
  readFile: (path) => readFileSync(path, 'utf8'),
  writeFile: (path, text) => writeFileSync(path, text),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * Runs the CLI and returns its exit code: 0 done, 1 reading, converting or writing failed, 2 bad
 * usage.
 */
export function main(argv: string[], io: Io = nodeIo): number {
  let args
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (err) {
    io.stderr(`${message(err)}\n${USAGE}\n`)
    return 2
  }
  if (args.values.help) {
    io.stdout(`${USAGE}\n`)
    return 0
  }
  if (args.positionals.length > 1) {
    io.stderr(`at most one input file\n${USAGE}\n`)
    return 2
  }
  const [input] = args.positionals
  let md: string
  try {
    md = io.readFile(input ?? 0)
  } catch (err) {
    io.stderr(`cannot read ${input ?? 'stdin'}: ${message(err)}\n`)
    return 1
  }
  let out: string
  try {
    out = `${JSON.stringify(toAdf(md), null, 2)}\n`
  } catch (err) {
    io.stderr(`cannot convert ${input ?? 'stdin'}: ${message(err)}\n`)
    return 1
  }
  if (args.values.out === undefined) {
    io.stdout(out)
    return 0
  }
  try {
    io.writeFile(args.values.out, out)
  } catch (err) {
    io.stderr(`cannot write ${args.values.out}: ${message(err)}\n`)
    return 1
  }
  return 0
}
