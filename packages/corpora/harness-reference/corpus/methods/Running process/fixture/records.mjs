#!/usr/bin/env node
// For every running process of one harness, say whether its per-process record exists and
// whether the record agrees with the process table. Read-only. It prints no id, path or token:
// only key names, counts and yes/no.
//
// usage: node records.mjs <process-name> <pid-record> <id-field> [id-flag ...]
//   process-name  the basename of argv[0], such as claude
//   pid-record    the record's path under the home directory, with {pid}, such as
//                 '.claude/sessions/{pid}.json'
//   id-field      the record's key that holds the session id, such as sessionId
//   id-flag       flags whose value is a session id, such as --session-id --resume
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const [name, template, idField, ...idFlags] = process.argv.slice(2)
const path = (pid) => join(homedir(), template.replace('{pid}', String(pid)))
const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20 })
  } catch (err) {
    return err.stdout ?? ''
  }
}

const rows = run('ps', ['-axww', '-o', 'pid=,tty=,args='])
  .split('\n')
  .map((line) => /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line))
  .filter(Boolean)
  .map((m) => ({ pid: Number(m[1]), tty: m[2], argv: m[3].split(' ') }))
const alive = new Set(rows.map((r) => r.pid))
const mine = rows.filter((r) => basename(r.argv[0]) === name)

const cwds = new Map()
let pid = 0
for (const line of run('lsof', ['-a', '-d', 'cwd', '-p', mine.map((r) => r.pid).join(','), '-Fpn']).split('\n')) {
  if (line.startsWith('p')) pid = Number(line.slice(1))
  else if (line.startsWith('n')) cwds.set(pid, line.slice(1))
}

const tally = new Map()
const keys = new Set()
const versions = new Set()
const count = (label) => tally.set(label, (tally.get(label) ?? 0) + 1)
for (const p of mine) {
  const where = p.tty === '??' || p.tty === '?' ? 'no tty' : 'on a tty'
  const flag = p.argv.findIndex((a) => idFlags.includes(a))
  const argvId = flag === -1 ? null : p.argv[flag + 1]
  if (!existsSync(path(p.pid))) {
    count(`${where}, no record`)
    continue
  }
  const record = JSON.parse(readFileSync(path(p.pid), 'utf8'))
  for (const k of Object.keys(record)) keys.add(k)
  count(`${where}, record, kind=${record.kind ?? '-'}`)
  versions.add(String(record.version ?? '-'))
  if (record.pid !== undefined) count(record.pid === p.pid ? 'record.pid is the pid' : 'record.pid differs')
  if (record.cwd !== undefined) count(record.cwd === cwds.get(p.pid) ? 'record.cwd is the process cwd' : 'record.cwd differs from the process cwd')
  if (argvId !== null) count(record[idField] === argvId ? `record.${idField} is the id in argv` : `record.${idField} differs from the id in argv`)
  else count('no id in argv')
}

const files = readdirSync(dirname(path(0))).filter((f) => /^\d+\.json$/.test(f))
const stale = files.filter((f) => !alive.has(Number(f.slice(0, -5)))).length

console.log(`processes named ${name}: ${mine.length}`)
for (const [label, n] of [...tally].sort()) console.log(`  ${n}  ${label}`)
console.log(`record versions: ${[...versions].sort().join(' ')}`)
console.log(`record keys: ${[...keys].sort().join(' ')}`)
console.log(`record files: ${files.length}, for a pid that is not running: ${stale}`)
