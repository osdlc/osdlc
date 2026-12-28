/**
 * Declaring a CLI's flags, built on commander. Nothing writes to a process
 * stream, nothing calls `process.exit`, and a usage error comes back as a
 * value. Help renders from the same declaration
 * the parser reads, so the two cannot disagree.
 */

import { Command, CommanderError, InvalidArgumentError, Option } from 'commander'

import type { CliIo } from './io.ts'
import { wrapText } from './wrap.ts'

/** What every flag declares. */
export interface FlagCommon {
  help: string
  short?: string
  /** Left out of the short help. `help({ all: true })` shows it. */
  hidden?: boolean
}

/** A flag that is present or absent. */
export interface BooleanFlag extends FlagCommon {
  kind: 'boolean'
  /**
   * Start true and spell the flag `--no-<name>`, for a default-on flag that
   * exists to opt out.
   */
  negatable?: boolean
}

/**
 * A flag with three states: `--exec` true, `--no-exec` false, absent
 * `undefined`. A boolean with a default cannot say "the command line did not
 * mention this", so a value from a configuration layer could never take
 * effect.
 */
export interface TristateFlag extends FlagCommon {
  kind: 'tristate'
  /** Help for the `--no-` form. Defaults to {@link FlagCommon.help}. */
  offHelp?: string
}

/** A flag taking one value. */
export interface StringFlag extends FlagCommon {
  kind: 'string'
  /** What the value is called in the help: `--config <path>`. */
  valueName?: string
  default?: string
  /** Refuse the run when it is absent. */
  required?: boolean
}

/**
 * A flag taking one number, written in decimal: `5`, `-0.5`, `1e3`. Empty
 * text, `NaN`, `Infinity`, `0x10` and trailing letters are refused, and so is
 * a number outside the limits. The help states the limits.
 */
export interface NumberFlag extends FlagCommon {
  kind: 'number'
  /** What the value is called in the help: `--port <port>`. `number` when left out. */
  valueName?: string
  /** Refuse a fraction, and a number too large to be exact. */
  integer?: boolean
  /** The smallest number allowed. */
  min?: number
  /** The largest number allowed. */
  max?: number
  /** Must itself keep to the limits. */
  default?: number
  /** Refuse the run when it is absent. Not together with a `default`. */
  required?: boolean
}

/** A flag taking one of a fixed set of values. */
export interface EnumFlag<C extends string = string> extends FlagCommon {
  kind: 'enum'
  valueName?: string
  choices: readonly C[]
  default?: C
  /** Refuse the run when it is absent. */
  required?: boolean
}

/** A flag taking several values: comma-joined, repeated, or both. */
export interface ListFlag extends FlagCommon {
  kind: 'list'
  valueName?: string
  /**
   * Omit it and an unmentioned flag parses to `undefined` rather than `[]`,
   * for the reason {@link TristateFlag} gives. Pass `[]` where empty is the
   * default.
   */
  default?: readonly string[]
  /** Split a single occurrence on commas (`--scope a,b`). On by default. */
  commaSeparated?: boolean
  /**
   * Take a value only after `=`. A bare `--remote` adds an empty entry,
   * `--remote=upstream` adds `upstream`, and in `--remote upstream` the
   * `upstream` stays a positional for the caller to read. Help shows
   * `--remote[=<name>]`. For a flag whose common case needs no value, where
   * reading the next word as its value would swallow a positional. It takes
   * no `short`.
   */
  valueAfterEquals?: boolean
}

/** A flag counted by how many times it appears: `-vv`. */
export interface CountFlag extends FlagCommon {
  kind: 'count'
}

/**
 * The declaration of one flag, of any kind: boolean, tristate, string,
 * number, enum, list or count.
 */
export type FlagDecl =
  BooleanFlag | TristateFlag | StringFlag | NumberFlag | EnumFlag | ListFlag | CountFlag

/**
 * The flags of a command line, keyed by the name each value is read under.
 */
export type FlagSpec = Record<string, FlagDecl>

/**
 * What one declaration parses to.
 *
 * A `default` or `required: true` makes the value certain. Commander fills in
 * a default and refuses a run that lacks a required flag, so neither reaches a
 * handler as `undefined`. Without either, the type must say the flag may be
 * absent. That is the purpose of {@link TristateFlag} and of a
 * {@link ListFlag} with no default.
 */
type FlagValue<D extends FlagDecl> = D extends BooleanFlag
  ? boolean
  : D extends TristateFlag
    ? boolean | undefined
    : D extends CountFlag
      ? number
      : D extends ListFlag
        ? D extends { default: readonly string[] }
          ? string[]
          : string[] | undefined
        : D extends EnumFlag<infer C>
          ? D extends { default: string } | { required: true }
            ? C
            : C | undefined
          : D extends NumberFlag
            ? D extends { default: number } | { required: true }
              ? number
              : number | undefined
            : D extends { default: string } | { required: true }
              ? string
              : string | undefined

/**
 * The parsed values of a command line's flags, keyed like the declaration.
 */
export type FlagValues<F extends FlagSpec> = { [K in keyof F]: FlagValue<F[K]> }

/**
 * The declaration of one positional argument.
 */
export interface PositionalDecl {
  name: string
  help?: string
  /** Takes the rest of the command line. Only the last positional may. */
  variadic?: boolean
  required?: boolean
}

/**
 * The declaration of a command line: its name, summary, flags and positional
 * arguments.
 */
export interface CliDecl<F extends FlagSpec> {
  /** The binary's name, as it appears in help and error messages. */
  name: string
  /** One line under the usage banner. */
  summary: string
  flags: F
  positionals?: readonly PositionalDecl[]
  /** Text after the options list, such as examples and config-file locations. */
  epilogue?: string
  /**
   * Used instead of {@link epilogue} in the short help. Omit it and the short
   * help drops the epilogue.
   */
  shortEpilogue?: string
  /**
   * Let commander own `-h, --help`: it prints and the parse reports `help`.
   *
   * Set it false for a tool with two help tiers. Commander acts as soon as it
   * reads `--help`, so it can never see `--help --all` together. The
   * tool then declares `help` in `flags` and renders the tier itself.
   */
  autoHelp?: boolean
  /**
   * The width help is wrapped to. When it is given, the epilogues are also
   * reflowed to it when the help is rendered: prose lines are filled again,
   * and lists, examples, tables, indented lines and fenced blocks are kept as
   * written (see `wrapText`). Leave it out and commander picks the width
   * (the terminal's, or 80), and the epilogues print as written.
   */
  width?: number
}

/**
 * What parsing an argv gives: the values, a request for help that was already
 * written, or an error message.
 */
export type ParseResult<F extends FlagSpec> =
  | { status: 'ok'; values: FlagValues<F>; positionals: string[] }
  | { status: 'help' }
  | { status: 'error'; message: string }

/**
 * A declared command line: parse an argv into typed values, and render its
 * help and usage text.
 */
export interface Cli<F extends FlagSpec> {
  /**
   * Read `argv`: the arguments after the binary name, never `process.argv`.
   *
   * `help` means `--help` was asked for and already written to `io`. The
   * caller returns {@link EXIT.ok} without doing anything else. `error`
   * carries commander's own wording, with no prefix and no trailing newline,
   * so the caller decides how to present it.
   */
  parse(argv: readonly string[], io: CliIo): ParseResult<F>
  /**
   * The rendered help text, for a caller that wants to print it itself.
   *
   * `{ all: true }` is the complete tier: `hidden` flags appear and the full
   * epilogue is used.
   */
  help(options?: { all?: boolean }): string
}

/**
 * `httpPort` → `http-port`: how a flag key is spelled on the command line.
 * The help, schema and router take it from here.
 * @internal
 */
export function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
}

/** `project-local` → `projectLocal`: the key commander files a long option's value under. */
function camelcase(long: string): string {
  return long.split('-').reduce((out, word) => out + word.charAt(0).toUpperCase() + word.slice(1))
}

/**
 * Refuse a name whose long form starts with `no-`.
 *
 * Commander reads `--no-cache` as the negation of a `cache` option and files
 * the parsed value under `cache`, so a flag declared `noCache` would be
 * declared, rendered and parsed under three different keys and always read
 * back as its default. Spell the flag positively and use `negatable` or
 * `tristate` for the opt-out form.
 */
function assertNotNegated(name: string): void {
  if (kebab(name).startsWith('no-')) {
    throw new Error(
      `defineCli: flag '${name}' renders as '--${kebab(name)}', which commander reads as a ` +
        `negation. Declare it positively and use kind 'tristate', or 'boolean' with ` +
        `negatable: true, for the off form.`,
    )
  }
}

/**
 * What a {@link NumberFlag} takes: `a whole number from 1 to 100`.
 * @internal
 */
export function numberLimits(decl: NumberFlag): string {
  const what = decl.integer === true ? 'a whole number' : 'a number'
  const { min, max } = decl
  if (min !== undefined && max !== undefined) return `${what} from ${min} to ${max}`
  if (min !== undefined) return `${what}, ${min} or more`
  if (max !== undefined) return `${what}, ${max} or less`
  return what
}

/**
 * Whether `value` is a number that `decl` allows.
 * @internal
 */
export function numberAllowed(decl: NumberFlag, value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (decl.integer !== true || Number.isSafeInteger(value)) &&
    (decl.min === undefined || value >= decl.min) &&
    (decl.max === undefined || value <= decl.max)
  )
}

/**
 * What is wrong with the declaration of a {@link NumberFlag}: limits that no
 * number meets, a default outside them, or a default for a required flag.
 * @internal
 */
export function numberMistake(decl: NumberFlag): string | undefined {
  const { min, max } = decl
  if (min !== undefined && max !== undefined && min > max) {
    return `has a min of ${min} above its max of ${max}`
  }
  if (decl.default === undefined) return undefined
  if (decl.required === true) return 'is required and has a default, which would never be used'
  return numberAllowed(decl, decl.default)
    ? undefined
    : `has the default ${decl.default}, which is not ${numberLimits(decl)}`
}

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

/**
 * A flag's help, with the limits of a {@link NumberFlag} that has any.
 * @internal
 */
export function flagHelp(decl: FlagDecl): string {
  if (decl.kind !== 'number') return decl.help
  const limited = decl.integer === true || decl.min !== undefined || decl.max !== undefined
  return limited ? `${decl.help} (${numberLimits(decl)})` : decl.help
}

/**
 * What the help calls the value of a flag that takes one.
 * @internal
 */
export function valueName(decl: StringFlag | NumberFlag | EnumFlag | ListFlag): string {
  return decl.valueName ?? (decl.kind === 'number' ? 'number' : 'value')
}

function optionFlags(name: string, decl: Exclude<FlagDecl, TristateFlag>): string {
  const long = kebab(name)
  const short = decl.short === undefined ? '' : `-${decl.short}, `
  if (decl.kind === 'boolean') return `${short}--${decl.negatable === true ? 'no-' : ''}${long}`
  if (decl.kind === 'count') return `${short}--${long}`
  return `${short}--${long} <${valueName(decl)}>`
}

/**
 * How a {@link ListFlag} with `valueAfterEquals` reads in the help.
 * @internal
 */
export function equalsTerm(name: string, decl: ListFlag): string {
  return `--${kebab(name)}[=<${valueName(decl)}>]`
}

/** The `valueAfterEquals` flags, by long form (`--remote`), each with its help term. */
function equalsFlags(flags: FlagSpec): Map<string, string> {
  const out = new Map<string, string>()
  for (const [name, decl] of Object.entries(flags)) {
    if (decl.kind === 'list' && decl.valueAfterEquals === true) {
      out.set(`--${kebab(name)}`, equalsTerm(name, decl))
    }
  }
  return out
}

/**
 * How the flags of a command line are spelled, for reading it before the
 * parser does.
 * @internal
 */
export interface FlagWords {
  /** The spellings that take the next word as their value: `--dir`, `-C`. */
  value: ReadonlySet<string>
  /** The short spellings that take no value: `-v`. */
  switches: ReadonlySet<string>
}

/**
 * The {@link FlagWords} of `flags`. A list that takes its value only after
 * `=` (`valueAfterEquals`) never takes the next word.
 * @internal
 */
export function flagWords(flags: FlagSpec): FlagWords {
  const value = new Set<string>()
  const switches = new Set<string>()
  for (const [name, decl] of Object.entries(flags)) {
    if (
      decl.kind === 'string' ||
      decl.kind === 'number' ||
      decl.kind === 'enum' ||
      decl.kind === 'list'
    ) {
      if (decl.kind === 'list' && decl.valueAfterEquals === true) continue
      value.add(`--${kebab(name)}`)
      if (decl.short !== undefined) value.add(`-${decl.short}`)
    } else if (decl.short !== undefined) switches.add(`-${decl.short}`)
  }
  return { value, switches }
}

/**
 * What `word`, which starts with `-`, spells, read as commander reads it.
 * `flags` are the flags in it: the word itself, or each one of a cluster such
 * as `-vf`. As commander does, a `-` inside a cluster starts a long flag, so
 * `-v-json` is `-v` and `--json`. `takesNext` is whether the next word is the
 * value of the last one: true for `--dir`, `-C` and `-vC`, false for
 * `-C../x`, where the value is attached. `ends` is whether no flag follows:
 * `-v-` is `-v` and the `--` terminator.
 * @internal
 */
export function readFlagWord(
  word: string,
  words: FlagWords,
): { flags: string[]; takesNext: boolean; ends: boolean } {
  if (word.startsWith('--')) {
    return { flags: [word], takesNext: words.value.has(word), ends: word === '--' }
  }
  const flags: string[] = []
  for (let i = 1; i < word.length; i++) {
    const short = `-${word[i]}`
    if (short === '--') {
      const long = readFlagWord(`-${word.slice(i)}`, words)
      return { ...long, flags: [...flags, ...long.flags] }
    }
    if (words.value.has(short)) {
      return { flags: [...flags, short], takesNext: i === word.length - 1, ends: false }
    }
    // Not a declared short: the parser refuses the word, so nothing in it counts.
    if (!words.switches.has(short)) return { flags: [word], takesNext: false, ends: false }
    flags.push(short)
  }
  return { flags, takesNext: false, ends: false }
}

/**
 * Spell each bare `--name` of a `valueAfterEquals` flag `--name=`, so
 * commander reads it as an empty value rather than taking the next word.
 * The value of another flag, as in `--message --name`, and anything after a
 * `--` terminator are not touched.
 */
function equalsOnly(
  argv: readonly string[],
  bare: ReadonlyMap<string, string>,
  words: FlagWords,
): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('-')) {
      out.push(arg)
      continue
    }
    const { flags, takesNext, ends } = readFlagWord(arg, words)
    if (ends) return [...out, ...argv.slice(i)]
    out.push(bare.has(flags.at(-1) ?? '') ? `${arg}=` : arg)
    if (takesNext && i + 1 < argv.length) out.push(argv[++i]!)
  }
  return out
}

/** A tristate becomes two options with no default on either. See {@link TristateFlag}. */
function buildOptions(name: string, decl: FlagDecl): Option[] {
  assertNotNegated(name)
  if (decl.kind === 'list' && decl.valueAfterEquals === true && decl.short !== undefined) {
    throw new Error(
      `defineCli: flag '${name}' takes its value after '=', which a short form cannot.`,
    )
  }
  if (decl.kind === 'tristate') {
    const long = kebab(name)
    const short = decl.short === undefined ? '' : `-${decl.short}, `
    return [
      new Option(`${short}--${long}`, decl.help),
      new Option(`--no-${long}`, decl.offHelp ?? decl.help),
    ]
  }
  return [buildOption(name, decl)]
}

function buildOption(name: string, decl: Exclude<FlagDecl, TristateFlag>): Option {
  const option = new Option(optionFlags(name, decl), flagHelp(decl))
  switch (decl.kind) {
    case 'boolean':
      // No explicit default: commander renders "(default: false)" in the help
      // for every boolean that has one. `parse` fills the value in afterwards.
      return option
    case 'count':
      return option.argParser((_, previous: number | undefined) => (previous ?? 0) + 1)
    case 'number': {
      const parsed = option.argParser((text: string) => {
        // `+ 0` makes `-0` a plain 0.
        const value = DECIMAL.test(text) ? Number(text) + 0 : NaN
        // Commander puts the flag and the text in front of this.
        if (!numberAllowed(decl, value)) {
          throw new InvalidArgumentError(`It takes ${numberLimits(decl)}.`)
        }
        return value
      })
      if (decl.default !== undefined) return parsed.default(decl.default)
      return decl.required === true ? parsed.makeOptionMandatory(true) : parsed
    }
    case 'enum': {
      const withChoices = option.choices([...decl.choices])
      if (decl.default !== undefined) return withChoices.default(decl.default)
      return decl.required === true ? withChoices.makeOptionMandatory(true) : withChoices
    }
    case 'list': {
      const split = decl.commaSeparated !== false
      // No `.default()`. Commander passes a custom argParser the option's
      // current value as `previous`, so a declared default would be present on
      // the first occurrence and be appended to rather than replaced. `parse`
      // fills the default in afterwards, where an explicitly given flag has
      // already won.
      return option.argParser((value: string, previous: string[] | undefined) => [
        ...(previous ?? []),
        ...(split ? value.split(',').map((part) => part.trim()) : [value]),
      ])
    }
    case 'string':
      return decl.required === true
        ? option.makeOptionMandatory(true)
        : decl.default === undefined
          ? option
          : option.default(decl.default)
  }
}

/**
 * Build a CLI from its declaration.
 *
 * The commander command is rebuilt on each `parse` call rather than kept. A
 * `Command` keeps parsed state, so a reused one leaks the previous run's
 * values into the next.
 */
export function defineCli<F extends FlagSpec>(decl: CliDecl<F>): Cli<F> {
  const terms = equalsFlags(decl.flags)
  const words = flagWords(decl.flags)
  for (const [name, flag] of Object.entries(decl.flags)) {
    const mistake = flag.kind === 'number' ? numberMistake(flag) : undefined
    if (mistake !== undefined) throw new Error(`defineCli: flag '${name}' ${mistake}.`)
  }
  const build = (io: CliIo, all = true): Command => {
    const command = new Command(decl.name)
      .description(decl.summary)
      .exitOverride()
      // Commander ignores excess arguments by default, which silently drops a
      // mistyped flag value.
      .allowExcessArguments(false)
      .helpOption(decl.autoHelp === false ? false : '-h, --help', 'show this message')
      .configureOutput({
        writeOut: (text) => io.stdout(text),
        writeErr: (text) => io.stderr(text),
        // Left on, commander prints the message as well as throwing it.
        outputError: () => {},
      })
    const width = decl.width
    command.configureHelp({
      ...(width === undefined ? {} : { helpWidth: width }),
      ...(terms.size === 0
        ? {}
        : { optionTerm: (option: Option) => terms.get(option.long ?? '') ?? option.flags }),
    })
    const epilogue = all ? decl.epilogue : decl.shortEpilogue
    if (epilogue !== undefined) {
      const text = width === undefined ? epilogue : wrapText(epilogue, width)
      command.addHelpText('after', `\n${text}`)
    }
    for (const [name, flag] of Object.entries(decl.flags)) {
      for (const option of buildOptions(name, flag)) {
        command.addOption(flag.hidden === true && !all ? option.hideHelp() : option)
      }
    }
    for (const positional of decl.positionals ?? []) {
      const inner = positional.variadic === true ? `${positional.name}...` : positional.name
      const wrapped = positional.required === true ? `<${inner}>` : `[${inner}]`
      command.argument(wrapped, positional.help ?? '')
    }
    return command
  }

  return {
    parse(argv, io) {
      const command = build(io)
      try {
        command.parse(equalsOnly(argv, terms, words), { from: 'user' })
      } catch (err) {
        if (!(err instanceof CommanderError)) throw err
        // Commander has already written the help text.
        if (err.code.startsWith('commander.help')) return { status: 'help' }
        // Commander prefixes its messages with `error: `. The caller adds its
        // own prefix, and both together would read "tooly: error: unknown option".
        return { status: 'error', message: err.message.replace(/^error:\s*/, '') }
      }
      // Fill in the defaults `buildOption` deliberately withheld. A negatable
      // boolean is not among them: commander starts a lone `--no-x` at true.
      const values = command.opts() as Record<string, unknown>
      for (const [name, flag] of Object.entries(decl.flags)) {
        // Commander files a value under the camelCased long name, so a key
        // such as 'project-local' lands under 'projectLocal'. Move it back.
        const attribute = camelcase(kebab(name))
        if (attribute !== name && Object.hasOwn(values, attribute)) {
          if (values[name] === undefined) values[name] = values[attribute]
          delete values[attribute]
        }
        if (values[name] !== undefined) continue
        if (flag.kind === 'boolean') values[name] = false
        else if (flag.kind === 'count') values[name] = 0
        else if (flag.kind === 'list' && flag.default !== undefined) {
          values[name] = [...flag.default]
        }
      }
      return {
        status: 'ok',
        values: values as FlagValues<F>,
        positionals: command.args,
      }
    },
    help(options) {
      // `outputHelp`, not `helpInformation`. The latter renders only the
      // generated body and drops anything added with `addHelpText`, so the
      // epilogue would be missing from the string a caller prints after a
      // usage error.
      let text = ''
      build(
        {
          stdout: (chunk) => {
            text += chunk
          },
          stderr: () => {},
        },
        options?.all ?? true,
      ).outputHelp()
      return text
    },
  }
}
