/**
 * `readProcArgs`: the exact arguments, the executable path and the starting environment of one
 * process on macOS, as the kernel keeps them.
 *
 * The kernel returns them from `sysctl` with `KERN_PROCARGS2`. Node.js reaches that call through
 * `node:ffi`, which is experimental. Node.js 26.9 and later have it, and 26.1 to 26.8 when
 * started with `--experimental-ffi`. Where the call cannot be made, `readProcArgs` returns null
 * and `procArgsSupport` says why. `parseProcArgs` reads the kernel's bytes and runs anywhere.
 * See `docs/planning/research/R-01-kern-procargs2.md` for the layout of those bytes and what
 * was checked.
 */

/** What the kernel keeps about how a process was started. */
export interface ProcArgs {
  /**
   * The path the kernel started the program from. It is the path the starter gave, so it can
   * be relative to the folder the starter was in.
   */
  executable: string
  /**
   * Every argument, apart and whole: an argument that holds a space is one entry, and an empty
   * argument is an empty entry. `argv[0]` is the name the program was started under.
   *
   * A program can write over its arguments while it runs, as Node.js does when a script sets
   * `process.title`. This is then what it wrote: the title, and usually empty entries after it.
   * After a title almost as long as the arguments, the last entries are environment entries,
   * and `env` lacks them.
   */
  argv: string[]
  /**
   * The environment the process started with, or null when the kernel leaves it out, as it
   * does for a program that ships with macOS. A name the process got twice keeps its first
   * value. A program that writes over its environment too can leave this empty or in part.
   */
  env: Record<string, string> | null
}

/** Whether {@link readProcArgs} can read on this machine and runtime. */
export type ProcArgsSupport =
  | { supported: true }
  | {
      supported: false
      /**
       * - `not-macos`: the system is not macOS.
       * - `no-ffi`: the runtime has no `node:ffi` module (Node.js before 26.1, Node.js 26.1 to
       *   26.8 started without `--experimental-ffi`, any Node.js started with
       *   `--no-experimental-ffi` or built without FFI, Bun).
       * - `ffi-refused`: `node:ffi` is there and would not make the call, as under Node.js's
       *   permission model without `--allow-ffi`.
       */
      reason: 'not-macos' | 'no-ffi' | 'ffi-refused'
      /** One sentence for a person. */
      message: string
    }

const CTL_KERN = 1
const KERN_ARGMAX = 8
const KERN_PROCARGS2 = 49

/** The largest pid `sysctl` takes: its `name` entries are C ints. */
const MAX_PID = 0x7fffffff

/** The kernel pads the executable path with NULs to a multiple of this many bytes. */
const POINTER_BYTES = 8

/** Without `ignoreBOM` the decoder drops a U+FEFF that starts an argument. */
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true })

/**
 * The names that start the kernel's own strings, which follow the environment. The kernel
 * adds `pfz` first. `stack_guard`, which it also always adds, covers a kernel that does not.
 */
const KERNEL_STRINGS = /^(?:pfz|stack_guard)=/

/**
 * What can stand first after a run of NULs when there is no environment. A program's start-up
 * writes NULs over `pfz`, `stack_guard` and `malloc_entropy`, and only over the value of
 * `ptr_munge`. The kernel adds `MallocNanoZone=1` after `pfz` for some programs. The last two
 * names cover a start-up that clears more.
 */
const KERNEL_STRINGS_LEFT =
  /^(?:MallocNanoZone=1$|(?:pfz|stack_guard|malloc_entropy|ptr_munge|main_stack|executable_file)=)/

/**
 * Whether the bytes end where the kernel ends them when it leaves the environment out. `at` is
 * the end of the last argument, and that is the place, except after empty arguments at the
 * start. The kernel skips those with the padding after the path, still counts as many strings
 * as there are arguments, and so runs on into what follows by one string for each.
 */
function environmentLeftOut(data: Uint8Array, at: number, argv: string[]): boolean {
  if (at >= data.length) return true
  const named = argv.findIndex((arg) => arg !== '')
  let extra = named === -1 ? argv.length : named
  // With only empty arguments, the kernel's skip goes on through the NULs after them.
  if (named === -1) while (data[at] === 0) at++
  for (; extra > 0 && at < data.length; extra--) {
    const end = data.indexOf(0, at)
    at = end === -1 ? data.length : end + 1
  }
  // Bytes that end before the kernel's count does have the whole environment in them.
  return extra === 0 && at >= data.length
}

/**
 * Reads the bytes `sysctl` returns for `KERN_PROCARGS2`: a 32-bit count of arguments, the
 * executable path, padding, the arguments, then the environment. Each string ends in a NUL.
 *
 * Returns null for bytes that do not have that shape. It needs neither macOS nor `node:ffi`,
 * so it also reads bytes fetched some other way.
 */
export function parseProcArgs(data: Uint8Array): ProcArgs | null {
  if (data.length < 4) return null
  const argc = new DataView(data.buffer, data.byteOffset, data.byteLength).getInt32(0, true)
  if (argc < 0) return null

  const pathEnd = data.indexOf(0, 4)
  if (pathEnd === -1) return null
  const executable = utf8.decode(data.subarray(4, pathEnd))

  // The arguments start at the next multiple of the pointer size after the path, counted from
  // the path's start. Skipping every NUL here instead would also skip an empty first
  // argument, and every later string would be read one place too early.
  let at = 4 + Math.ceil((pathEnd + 1 - 4) / POINTER_BYTES) * POINTER_BYTES
  for (let i = pathEnd; i < at && i < data.length; i++) {
    if (data[i] !== 0) return null
  }

  const argv: string[] = []
  for (let i = 0; i < argc; i++) {
    const end = data.indexOf(0, at)
    if (end === -1) return null
    argv.push(utf8.decode(data.subarray(at, end)))
    at = end + 1
  }

  // When the kernel gives the environment, its own strings always follow, even for a process
  // started with none.
  if (environmentLeftOut(data, at, argv)) return { executable, argv, env: null }

  // A program that wrote a short title over its arguments filled the rest of them with NULs,
  // more than its count of arguments takes up. The environment starts after those. With no
  // environment, the kernel's own strings do.
  if (data[at] === 0) {
    while (data[at] === 0) at++
    const end = data.indexOf(0, at)
    const next = utf8.decode(data.subarray(at, end === -1 ? data.length : end))
    if (KERNEL_STRINGS_LEFT.test(next)) return { executable, argv, env: {} }
  }

  // The kernel pads the environment's end with NULs to the pointer size, then adds strings of
  // its own. So the environment ends at an empty string, or, when it needed no padding, at
  // the first of the kernel's strings, which starts on a pointer boundary.
  const seen = new Map<string, string>()
  while (at < data.length) {
    const end = data.indexOf(0, at)
    if (end === -1 || end === at) break
    const entry = utf8.decode(data.subarray(at, end))
    if ((at - 4) % POINTER_BYTES === 0 && KERNEL_STRINGS.test(entry)) break
    const eq = entry.indexOf('=')
    if (eq > 0 && !seen.has(entry.slice(0, eq))) seen.set(entry.slice(0, eq), entry.slice(eq + 1))
    at = end + 1
  }
  return { executable, argv, env: Object.fromEntries(seen) }
}

/** `int sysctl(int *name, u_int namelen, void *oldp, size_t *oldlenp, void *newp, size_t newlen)` */
type Sysctl = (
  name: Int32Array,
  namelen: number,
  oldp: Uint8Array | Int32Array,
  oldlenp: BigUint64Array,
  newp: null,
  newlen: bigint,
) => number

/** The part of `node:ffi` used here. The module is experimental, so its own types move. */
interface Ffi {
  dlopen(
    path: null,
    definitions: { sysctl: { arguments: readonly string[]; return: string } },
  ): { functions: { sysctl: Sysctl } }
}

/** `sysctl`, with a buffer as large as the kernel's limit on arguments and environment. */
interface Reader {
  sysctl: Sysctl
  buffer: Uint8Array
}

interface Loaded {
  support: ProcArgsSupport
  /** Null exactly when `support.supported` is false. */
  reader: Reader | null
}

type Unsupported = Extract<ProcArgsSupport, { supported: false }>

function unsupported(reason: Unsupported['reason'], message: string): Loaded {
  return { support: { supported: false, reason, message }, reader: null }
}

function load(): Loaded {
  // A browser bundle, or a worker runtime with no Node.js globals.
  if (typeof process === 'undefined') {
    return unsupported('no-ffi', 'this runtime has no node:ffi module')
  }
  if (process.platform !== 'darwin') {
    return unsupported('not-macos', `macos-procargs reads macOS only, not ${process.platform}`)
  }
  let ffi: Ffi | undefined
  try {
    // Not a static import: that fails the whole module on a runtime without `node:ffi`.
    ffi = process.getBuiltinModule?.('node:ffi') as unknown as Ffi | undefined
  } catch {
    ffi = undefined
  }
  if (ffi === undefined) {
    // Bun also fills in `process.versions.node`, with the Node.js version it stands in for.
    const bun = process.versions['bun']
    const runtime = bun === undefined ? `Node.js ${process.versions.node}` : `Bun ${bun}`
    return unsupported(
      'no-ffi',
      `this runtime has no node:ffi module (${runtime}). Node.js 26.9 and later have it, unless started with --no-experimental-ffi. Node.js 26.1 to 26.8 have it when started with --experimental-ffi`,
    )
  }
  try {
    // `null` opens the running program itself, which already has the system library loaded.
    const { sysctl } = ffi.dlopen(null, {
      sysctl: {
        arguments: ['pointer', 'uint32', 'pointer', 'pointer', 'pointer', 'uint64'],
        return: 'int32',
      },
    }).functions
    const argmax = new Int32Array(1)
    const name = new Int32Array([CTL_KERN, KERN_ARGMAX])
    if (sysctl(name, name.length, argmax, new BigUint64Array([4n]), null, 0n) !== 0) {
      return unsupported('ffi-refused', 'sysctl would not give the size limit of the arguments')
    }
    return {
      support: { supported: true },
      reader: { sysctl, buffer: new Uint8Array(argmax[0]!) },
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return unsupported('ffi-refused', `node:ffi would not call sysctl: ${detail}`)
  }
}

let loaded: Loaded | undefined

/**
 * Says whether {@link readProcArgs} can read here, and why not when it cannot. The answer is
 * worked out once for the life of the process. The first call loads `node:ffi`, and Node.js
 * then prints its one warning that the module is experimental.
 */
export function procArgsSupport(): ProcArgsSupport {
  loaded ??= load()
  return loaded.support
}

/**
 * Reads how the process `pid` was started. Synchronous, and it changes nothing.
 *
 * Returns null when that is not known: the process has gone, has exited and not yet been
 * collected, or belongs to another user (root reads every process); `pid` is not a process id;
 * its arguments and environment come within about a kilobyte of the kernel's limit, 1 MB
 * together (the arguments alone, where the kernel leaves the environment out); or the call
 * cannot be made here at all, which {@link procArgsSupport} tells apart. It never throws.
 *
 * A pid is given to a new process after its process exits, so check that the answer is the
 * program you expected.
 */
export function readProcArgs(pid: number): ProcArgs | null {
  if (!Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) return null
  const { reader } = (loaded ??= load())
  if (reader === null) return null
  const { sysctl, buffer } = reader
  const name = new Int32Array([CTL_KERN, KERN_PROCARGS2, pid])
  const length = new BigUint64Array([BigInt(buffer.length)])
  try {
    if (sysctl(name, name.length, buffer, length, null, 0n) !== 0) return null
  } catch {
    // `node:ffi` is experimental: a Node.js release may change how a call is made.
    return null
  }
  const size = Number(length[0])
  // A full buffer was too small: the kernel then keeps the end of the data, not the start,
  // and still reports success. That takes arguments and environment within about a kilobyte
  // of the kernel's limit.
  if (size >= buffer.length) return null
  return parseProcArgs(buffer.subarray(0, size))
}
