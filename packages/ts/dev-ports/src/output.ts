/** One line to stdout: what the caller asked for. */
export function print(line: string | number): void {
  process.stdout.write(`${line}\n`)
}

/** One line to stderr: anything else, so a script can read stdout. */
export function warn(line: string): void {
  process.stderr.write(`${line}\n`)
}
