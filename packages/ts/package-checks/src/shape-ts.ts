/**
 * The shape every TypeScript package keeps, as checks over data that
 * `check-ts.ts` reads from disk and from the packed tarball. The standard is
 * S-package-shape-ts in osdlc/osdlc. The rules below name osdlc's settings;
 * `package-checks.json` can change the licence, author, base engine, config
 * packages and the catalog rule.
 *
 *   - `exports` has no `bun` condition. A stylesheet entry (`./X.css`) and a
 *     JSON Schema entry (`./schemas/X.json`) are plain paths. The standard
 *     also makes every other entry `types` and `default` under dist/; no check
 *     here enforces that.
 *   - The tarball ships no TypeScript source. A hand-written `.d.ts` is fine.
 *   - The tarball ships no source maps: they would point at the unshipped source.
 *   - No script invokes bun, and `@types/bun` is not a dependency of any kind.
 *   - tsconfig.json and tsconfig.build.json set no `customConditions`, map no
 *     `paths` entry to a file outside the package, and do not add bun types.
 *     Packages resolve each other through their built dist/, so a typecheck
 *     runs after the build.
 *
 * On top of that, the conventions every package keeps (conventionProblems):
 *
 *   - `author` is `sksizer`.
 *   - `engines.node` is a subset of `>=22` and of every workspace dependency's
 *     range, so a package never claims a runtime its dependency refuses.
 *   - `typecheck` checks the source and the build config, with `vue-tsc` in
 *     place of `tsc` when `src/` holds a `.vue` file. `smoke` runs
 *     `tests/smoke.mjs`, which exists.
 *   - Source lives in `src/` (no TypeScript at the package root but
 *     vitest.config.ts), tests in `tests/` (no `*.test.ts` under `src/`), and
 *     `examples/` holds at least one `*.test.ts`. tsconfig.build.json emits
 *     `src` with `rootDir: "src"`, so `dist/` mirrors `src/`.
 *   - `docs/` holds only `planning/` and `guide/`. `planning/` has a README
 *     index. Each page in `guide/` has a `title` in its frontmatter, which the
 *     site that publishes it requires.
 *   - CHANGELOG.md starts `# <package name>`. README.md has `## Install` and
 *     `## Licence` sections. `.gitignore` lists node_modules/, dist/, coverage/.
 *   - A third-party dependency listed in pnpm-workspace.yaml's `catalog:` is
 *     written `catalog:`. The packed manifest has no `catalog:` or
 *     `workspace:` range left.
 *   - No per-package copy of the root lint config (`rootLintConfig`): the one
 *     at the repository root applies.
 *   - The config packages (`configPackages`; osdlc's are tsconfig and
 *     prettier-config) ship no code, so they are exempt from the build, test,
 *     src, examples and smoke rules, and instead are ESM with an `exports`
 *     map, `sideEffects: false`, a SECURITY.md and a CONTRIBUTING.md.
 *
 * Each check returns a list of problems, empty when the package is fine.
 * tests/shape-ts.test.ts tests them, and tests/shape-layer.test.ts the Nuxt
 * layer rules.
 */
import { posix } from 'node:path'

import semver from 'semver'
import { parse as parseYaml } from 'yaml'

import { OSDLC } from './config.ts'
import { linesOf, section, showsInstall } from './markdown.ts'

/** A parsed package.json: only the fields the checks read. */
export interface PackageJson {
  name?: string
  main?: string
  author?: string
  type?: string
  sideEffects?: boolean
  exports?: unknown
  files?: string[]
  engines?: { node?: unknown }
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const

type DepField = (typeof DEP_FIELDS)[number]

/** A parsed tsconfig: only the fields the checks read. */
export interface Tsconfig {
  compilerOptions?: {
    customConditions?: unknown
    paths?: Record<string, unknown>
    types?: string[]
    rootDir?: string
  }
  include?: string[]
}

/**
 * `text` as JSON: strips line and block comments and one trailing comma before
 * `}` or `]`, outside strings. Throws a `SyntaxError` when the rest is not
 * JSON, for an unterminated string or block comment, and for a comma with no
 * value before it. A copy of system-model's `src/plugins/support/jsonc.ts`,
 * kept in step with it: system-model does not export it.
 */
export function parseJsonc(text: string): unknown {
  return JSON.parse(stripJsonc(text.replace(/^\uFEFF/, '')))
}

/** `text` with comments and trailing commas removed, strings left alone. */
function stripJsonc(text: string): string {
  let out = ''
  // Where a comma waits to be written: dropped if the next token closes.
  let pendingComma = ''
  // The last character written that is not whitespace or a comment.
  let last = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const next = text[i + 1]
    if (ch === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      out += pendingComma + text.slice(i, end + 1)
      pendingComma = ''
      last = '"'
      i = end
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1) throw new SyntaxError('unterminated block comment')
      i = end + 1
      out += ' '
      continue
    }
    if (ch === ',') {
      if (last === '' || last === '[' || last === '{' || pendingComma !== '') {
        // No value before it: write it as is, so JSON.parse refuses it.
        out += pendingComma + ch
        pendingComma = ''
        last = ch
        continue
      }
      pendingComma = ','
      continue
    }
    if (/\s/.test(ch)) {
      if (pendingComma === '') out += ch
      else pendingComma += ch
      continue
    }
    if ((ch === '}' || ch === ']') && pendingComma !== '') {
      out += pendingComma.slice(1)
    } else {
      out += pendingComma
    }
    pendingComma = ''
    out += ch
    last = ch
  }
  return out + pendingComma
}

/** The `exports` paths at which a `bun` condition appears. */
export function bunConditions(exportsField: unknown, path = 'exports'): string[] {
  if (exportsField === null || typeof exportsField !== 'object') return []
  const found: string[] = []
  for (const [key, value] of Object.entries(exportsField)) {
    if (key === 'bun') found.push(`${path}.bun`)
    found.push(...bunConditions(value, `${path}[${JSON.stringify(key)}]`))
  }
  return found
}

/** The packed files that are source maps (`.js.map`, `.d.ts.map`), which would point at unshipped source. */
export function shippedSourceMaps(packedFiles: string[]): string[] {
  return packedFiles.filter((f) => f.endsWith('.map'))
}

/** The packed files that are TypeScript source: `.ts`, `.mts`, `.cts`, `.tsx`, but not `.d.ts`. */
export function shippedSource(packedFiles: string[]): string[] {
  return packedFiles.filter((f) => /\.(ts|mts|cts|tsx)$/.test(f) && !/\.d\.[mc]?ts$/.test(f))
}

/** The scripts that invoke bun, as `name: command`. */
export function bunScripts(scripts: Record<string, string> = {}): string[] {
  return Object.entries(scripts)
    .filter(([, command]) => /(^|[\s;&|()`]|-c\s*["'])(bun|bunx)($|[\s;&|()<>`])/.test(command))
    .map(([name, command]) => `${name}: ${command}`)
}

/** True when a `paths` target is outside the package: above it, or absolute. */
function outsidePackage(target: string): boolean {
  // `${configDir}` is the folder of the tsconfig, here the package.
  const path = posix.normalize(target.replace(/^\$\{configDir\}/, '.'))
  return path === '..' || path.startsWith('../') || posix.isAbsolute(path)
}

/** What is wrong with one parsed tsconfig, named `file` in the messages. */
export function tsconfigProblems(file: string, config: Tsconfig | undefined): string[] {
  const options = config?.compilerOptions ?? {}
  const problems: string[] = []
  if ('customConditions' in options) {
    problems.push(`${file} sets customConditions; workspace packages resolve through dist/`)
  }
  for (const [alias, targets] of Object.entries(options.paths ?? {})) {
    for (const target of Array.isArray(targets) ? targets : []) {
      if (outsidePackage(target)) {
        problems.push(`${file} maps ${alias} to ${target}, outside the package`)
      }
    }
  }
  if ((options.types ?? []).some((t) => /^(@types\/bun|bun-types|bun)(\/|$)/.test(t)))
    problems.push(`${file} adds the bun types`)
  return problems
}

/** What is wrong when the package names `@types/bun` in any dependency field. */
function bunTypesProblems(pkg: PackageJson): string[] {
  return DEP_FIELDS.filter((field) => pkg[field]?.['@types/bun'] !== undefined).map(
    (field) => `@types/bun is in ${field}; tests run on Vitest under Node`,
  )
}

/**
 * Every problem with the package's shape.
 *
 * `pkg` is the parsed package.json, `packedFiles` the paths in the tarball
 * relative to the package, `tsconfigs` the parsed tsconfig files by file name.
 */
export function shapeProblems({
  pkg,
  packedFiles,
  tsconfigs,
}: {
  pkg: PackageJson
  packedFiles: string[]
  tsconfigs: Record<string, Tsconfig>
}): string[] {
  const problems: string[] = []
  for (const path of bunConditions(pkg.exports)) {
    problems.push(`${path}: remove the bun condition; exports is { types, default } under dist/`)
  }
  for (const f of shippedSource(packedFiles))
    problems.push(`the tarball ships TypeScript source: ${f}`)
  for (const f of shippedSourceMaps(packedFiles)) {
    problems.push(
      `the tarball ships a source map for unshipped source: ${f}; set declarationMap false`,
    )
  }
  for (const s of bunScripts(pkg.scripts)) problems.push(`script invokes bun, use Node: ${s}`)
  problems.push(...bunTypesProblems(pkg))
  for (const [file, config] of Object.entries(tsconfigs)) {
    problems.push(...tsconfigProblems(file, config))
  }
  return problems
}

// ---------------------------------------------------------------------------
// Conventions

/** The `typecheck` script: the source and tests, then the emit config. */
export const TYPECHECK = 'tsc --noEmit && tsc -p tsconfig.build.json --noEmit'

/**
 * The `typecheck` script of a package with a Vue single-file component under
 * `src/`: the same two checks with `vue-tsc`, because `tsc` cannot read a
 * `.vue` file.
 */
export const TYPECHECK_VUE = 'vue-tsc --noEmit && vue-tsc -p tsconfig.build.json --noEmit'

const GITIGNORE_ENTRIES = ['node_modules/', 'dist/', 'coverage/']

/** The `catalog:` entries of a pnpm-workspace.yaml, as `{ name: version }`. */
export function parseCatalog(text: string): Record<string, string> {
  const catalog: Record<string, string> = {}
  let inside = false
  for (const line of linesOf(text)) {
    if (/^catalog:\s*(#.*)?$/.test(line)) {
      inside = true
      continue
    }
    if (!inside || line.trim() === '' || line.startsWith('#')) continue
    if (/^\S/.test(line)) break
    const m = line.match(
      /^\s+(?:'([^']+)'|"([^"]+)"|([^\s:#]+)):\s*(?:'([^']*)'|"([^"]*)"|([^\s#]+))/,
    )
    if (m) catalog[(m[1] ?? m[2] ?? m[3])!] = (m[4] ?? m[5] ?? m[6])!
  }
  return catalog
}

/** What is wrong with `author`, which must be `author`; nothing when `author` is null. */
export function authorProblems(pkg: PackageJson, author: string | null = OSDLC.author): string[] {
  if (author === null || pkg.author === author) return []
  return [`author is ${JSON.stringify(pkg.author)}; set "author": "${author}"`]
}

/**
 * What is wrong with `engines.node`: it must exist, be a subset of
 * `baseEngine` and of the range of every workspace dependency that declares
 * one. `engines` maps a dependency name to its range, for the workspace
 * packages only.
 */
export function enginesProblems(
  pkg: PackageJson,
  engines: Record<string, string>,
  baseEngine: string = OSDLC.baseEngine,
): string[] {
  const range = pkg.engines?.node
  if (typeof range !== 'string' || semver.validRange(range) === null) {
    return [
      `engines.node is ${JSON.stringify(range)}; declare a range, ${baseEngine} unless a dependency needs less`,
    ]
  }
  const problems: string[] = []
  if (!semver.subset(range, baseEngine)) {
    problems.push(`engines.node ${range} is wider than ${baseEngine}; narrow it`)
  }
  const deps = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }
  for (const dep of Object.keys(deps).sort()) {
    // An own key only: a dependency named `constructor` is not in the map.
    const depRange = Object.hasOwn(engines, dep) ? engines[dep] : undefined
    if (depRange === undefined) continue
    if (!semver.subset(range, depRange)) {
      problems.push(
        `engines.node ${range} is wider than ${dep}'s ${depRange}; a package may not claim a runtime its dependency refuses, so set it to ${depRange}`,
      )
    }
  }
  return problems
}

/** What is wrong with the `typecheck` and `smoke` scripts. */
export function scriptProblems(pkg: PackageJson, files: string[]): string[] {
  const problems: string[] = []
  const hasVue = files.some((f) => f.startsWith('src/') && f.endsWith('.vue'))
  const typecheck = hasVue ? TYPECHECK_VUE : TYPECHECK
  if (pkg.scripts?.typecheck !== typecheck) {
    problems.push(
      `scripts.typecheck is ${JSON.stringify(pkg.scripts?.typecheck)}; set it to "${typecheck}"`,
    )
  }
  if (pkg.scripts?.smoke !== 'node tests/smoke.mjs') {
    problems.push('scripts.smoke is not "node tests/smoke.mjs"; add the script and the smoke check')
  }
  if (!files.includes('tests/smoke.mjs')) {
    problems.push(
      'tests/smoke.mjs is missing; add a smoke check that imports every entry from the built package',
    )
  }
  return problems
}

const TS_FILE = /\.(ts|mts|cts|tsx)$/

/**
 * What is wrong with the layout of a code package. `files` are the package's
 * files relative to its directory (not node_modules, dist or coverage), with `/`.
 */
export function layoutProblems(
  files: string[],
  tsconfigs: Record<string, Tsconfig> = {},
): string[] {
  const problems: string[] = []
  for (const f of files) {
    if (!f.includes('/') && TS_FILE.test(f) && f !== 'vitest.config.ts') {
      problems.push(`${f} sits at the package root; move TypeScript source into src/`)
    }
    if (f.startsWith('src/') && /\.(test|spec)\.[mc]?[jt]sx?$/.test(f)) {
      problems.push(`${f} is a test under src/; move it to tests/`)
    }
  }
  if (!files.some((f) => f.startsWith('src/') && TS_FILE.test(f))) {
    problems.push('src/ has no TypeScript source; keep the source under src/')
  }
  if (!files.some((f) => /^examples\/.*\.test\.ts$/.test(f))) {
    problems.push(
      'examples/ has no *.test.ts; add one that runs the README example through the package name',
    )
  }
  const build = tsconfigs['tsconfig.build.json']
  if (build !== undefined) {
    if (build.compilerOptions?.rootDir !== 'src') {
      problems.push('tsconfig.build.json: set "rootDir": "src" so dist/ mirrors src/')
    }
    const include = build.include ?? []
    if (include.length !== 1 || include[0] !== 'src') {
      problems.push('tsconfig.build.json: set "include": ["src"]')
    }
  }
  return problems
}

const DOCS_FOLDERS = ['planning', 'guide']

/** What is wrong with the `docs/` folder. */
export function docsProblems(files: string[]): string[] {
  const docs = files.filter((f) => f.startsWith('docs/'))
  if (docs.length === 0) return []
  const problems: string[] = []
  // guide/ is the user guide the site publishes under the library's page.
  const outside = [...new Set(docs.map((f) => f.split('/')[1]!))].filter(
    (d) => !DOCS_FOLDERS.includes(d),
  )
  for (const d of outside.sort())
    problems.push(`docs/${d} is outside docs/planning/ and docs/guide/; move it under one`)
  if (
    docs.some((f) => f.startsWith('docs/planning/')) &&
    !files.includes('docs/planning/README.md')
  ) {
    problems.push('docs/planning/README.md is missing; add the index of the planning documents')
  }
  return problems
}

/** The guide pages among a package's `files`: the ones the site publishes, so not `_partial.md`. */
export function guidePages(files: string[]): string[] {
  return files.filter((f) => /^docs\/guide\/(.+\/)?[^/_][^/]*\.mdx?$/.test(f))
}

/**
 * What is wrong with the pages of `docs/guide/`, as `{ path: text }`. Each
 * needs a `title` in its YAML frontmatter: the site takes the page's heading
 * from it, and its whole build fails on a page without one.
 */
export function guideProblems(pages: Record<string, string>): string[] {
  const problems: string[] = []
  for (const [file, text] of Object.entries(pages)) {
    const yaml = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text)
    let title: unknown
    try {
      // `m` lets ^ match any line; frontmatter is only at the start of the file.
      if (yaml?.index === 0) title = (parseYaml(yaml[1]!) as { title?: unknown } | null)?.title
    } catch (err) {
      problems.push(
        `${file} has frontmatter that is not YAML: ${(err as Error).message.split('\n')[0]}`,
      )
      continue
    }
    if (typeof title !== 'string' || title.trim() === '') {
      problems.push(
        `${file} has no title; start it with frontmatter that has one: "---", "title: …", "---"`,
      )
    }
  }
  return problems
}

/** What is wrong with the first line of CHANGELOG.md. Nothing when there is no changelog. */
export function changelogProblems(name: string, changelog: string | null): string[] {
  if (changelog === null) return []
  const first = linesOf(changelog)[0]!
  return first === `# ${name}`
    ? []
    : [`CHANGELOG.md starts ${JSON.stringify(first)}; start it "# ${name}"`]
}

/**
 * What is wrong with README.md's `## Install` and `## Licence` sections. The
 * Licence section names `license` and links each of `licenseFiles`.
 */
export function readmeProblems(
  name: string,
  readme: string,
  license: string = OSDLC.license,
  licenseFiles: string[] = OSDLC.licenseFiles,
): string[] {
  const problems: string[] = []
  const install = section(readme, 'Install')
  if (install === null) {
    problems.push(`README.md has no "## Install" section; add one with \`npm install ${name}\``)
  } else if (!showsInstall(install, 'npm install', name)) {
    problems.push(`README.md "## Install" does not show \`npm install ${name}\``)
  }
  const licence = section(readme, 'Licence')
  if (licence === null) {
    problems.push(
      `README.md has no "## Licence" section; add \`${license}\` and link ${licenseFiles.join(' and ')}`,
    )
  } else {
    if (!licence.includes(license))
      problems.push(`README.md "## Licence" does not say \`${license}\``)
    for (const file of licenseFiles) {
      if (!licence.includes(`](./${file})`))
        problems.push(`README.md "## Licence" does not link ${file}`)
    }
  }
  return problems
}

/** What is wrong with .gitignore. `gitignore` is null when the file is missing, which is a problem. */
export function gitignoreProblems(gitignore: string | null): string[] {
  if (gitignore === null) return ['.gitignore is missing; list node_modules/, dist/ and coverage/']
  const lines = gitignore.split('\n').map((l) => l.trim())
  return GITIGNORE_ENTRIES.filter((e) => !lines.includes(e)).map(
    (e) => `.gitignore does not list ${e}`,
  )
}

/**
 * Third-party dependencies that the pnpm catalog covers must be written `catalog:`.
 * Peer ranges are exempt: they say which versions work, not which one to install.
 */
export function catalogProblems(pkg: PackageJson, catalog: Record<string, string>): string[] {
  const problems: string[] = []
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [dep, range] of Object.entries(pkg[field as DepField] ?? {})) {
      const pinned = Object.hasOwn(catalog, dep)
      if (pinned && range !== 'catalog:') {
        problems.push(
          `${field}.${dep} is ${JSON.stringify(range)}; pnpm-workspace.yaml's catalog pins it, so write "catalog:"`,
        )
      }
      if (range === 'catalog:' && !pinned) {
        problems.push(
          `${field}.${dep} is "catalog:" but pnpm-workspace.yaml's catalog has no ${dep}`,
        )
      }
    }
  }
  return problems
}

/** What is left unresolved in the manifest `pnpm pack` wrote into the tarball. */
export function packedManifestProblems(manifest: PackageJson): string[] {
  const problems: string[] = []
  for (const field of DEP_FIELDS) {
    for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
      if (/^(catalog|workspace):/.test(range)) {
        problems.push(
          `the packed ${field}.${dep} is ${JSON.stringify(range)}; pack with pnpm so it becomes a version`,
        )
      }
    }
  }
  return problems
}

/** What is wrong with a config package, one of `configPackages`. */
export function configPackageProblems(pkg: PackageJson, files: string[]): string[] {
  const problems: string[] = []
  if (pkg.type !== 'module') problems.push('type is not "module"; set "type": "module"')
  if (pkg.exports === null || typeof pkg.exports !== 'object') {
    problems.push('exports is missing; map every file a consumer may name')
  }
  if (pkg.sideEffects !== false) problems.push('sideEffects is not false; set "sideEffects": false')
  for (const file of ['SECURITY.md', 'CONTRIBUTING.md']) {
    if (!files.includes(file)) problems.push(`${file} is missing; add it as the code packages have`)
    else if (!(pkg.files ?? []).includes(file))
      problems.push(`package.json "files" does not list ${file}`)
  }
  return problems
}

/** The packages a Nuxt layer names as peers: the host app supplies them. */
export const LAYER_PEERS = ['nuxt', 'vue', '@nuxt/ui']

/** The script every Nuxt layer runs as its smoke check. */
export const LAYER_SMOKE = 'package-checks layer-smoke'

/** The layer's entry, which `main` names and `extends` loads. */
export const LAYER_CONFIG = 'nuxt.config.ts'

/** What is wrong with a Nuxt layer's `smoke` script. */
export function layerScriptProblems(pkg: PackageJson): string[] {
  if (pkg.scripts?.smoke === LAYER_SMOKE) return []
  return [`scripts.smoke is not "${LAYER_SMOKE}"; a layer is smoked by installing it in a Nuxt app`]
}

/** True when the `files` allow-list entry covers the package-relative `file`. */
function listed(files: string[], file: string): boolean {
  return files.some((entry) => {
    const e = posix.normalize(entry).replace(/^\.\//, '').replace(/\/$/, '')
    return e === file || file.startsWith(`${e}/`)
  })
}

/**
 * What is wrong with the manifest of a Nuxt layer, one of `nuxtLayers`.
 * `files` are the package's files relative to it. A layer is consumed by
 * `extends` in `nuxt.config.ts`, which resolves the package root and loads
 * its `nuxt.config.ts`, so `main` names that file and there is no `exports`.
 */
export function layerManifestProblems(pkg: PackageJson, files: string[]): string[] {
  const problems: string[] = []
  if (pkg.type !== 'module') problems.push('type is not "module"; set "type": "module"')
  if (pkg.main !== `./${LAYER_CONFIG}`) {
    problems.push(`main is ${JSON.stringify(pkg.main)}; set "main": "./${LAYER_CONFIG}"`)
  }
  if (pkg.exports !== undefined) {
    problems.push(
      'exports is set; a layer is loaded by path, so an exports map would hide its files',
    )
  }
  for (const peer of LAYER_PEERS) {
    if (pkg.peerDependencies?.[peer] === undefined) {
      problems.push(`peerDependencies.${peer} is missing; the host app supplies it`)
    }
    for (const field of ['dependencies', 'optionalDependencies'] as const) {
      if (pkg[field]?.[peer] !== undefined) {
        problems.push(`${field}.${peer} is set; ${peer} is a peer, so a second copy cannot install`)
      }
    }
  }
  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    problems.push('files is missing; list what ships, since a layer ships source')
  } else if (pkg.files.some((f) => ['.', './', '*', '**'].includes(f))) {
    problems.push('files lists everything; name each file and folder that ships')
  } else if (!listed(pkg.files, LAYER_CONFIG)) {
    problems.push(`files does not list ${LAYER_CONFIG}`)
  }
  if (!files.includes(LAYER_CONFIG)) {
    problems.push(`${LAYER_CONFIG} is missing at the package root`)
  }
  return problems
}

// Test and story folders at the package root, and test or story files anywhere. A folder deeper
// in the layer may be named `tests` or `stories` (a page or component folder) and still ship.
const NOT_SHIPPED =
  /^(tests?|__tests__|stories|\.storybook)\/|(^|\/)__tests__\/|\.(test|spec|stories)\.[mc]?[jt]sx?$|\.stories\.vue$/

/**
 * What is wrong with the tarball of a Nuxt layer. It ships source, so it
 * needs no `dist/`, but it carries no tests, stories or source maps.
 */
export function layerPackedProblems(packedFiles: string[]): string[] {
  const problems: string[] = []
  if (!packedFiles.includes(LAYER_CONFIG)) problems.push(`the tarball has no ${LAYER_CONFIG}`)
  for (const f of packedFiles) {
    if (NOT_SHIPPED.test(f)) problems.push(`the tarball ships a test or story: ${f}`)
    else if (f.endsWith('.map')) problems.push(`the tarball ships a source map: ${f}`)
  }
  return problems
}

/**
 * Every problem with a Nuxt layer's shape, in place of {@link shapeProblems}:
 * source ships, so only the bun and tsconfig rules carry over.
 */
export function layerShapeProblems({
  pkg,
  packedFiles,
  tsconfigs,
}: {
  pkg: PackageJson
  packedFiles: string[]
  tsconfigs: Record<string, Tsconfig>
}): string[] {
  const problems = layerPackedProblems(packedFiles)
  for (const s of bunScripts(pkg.scripts)) problems.push(`script invokes bun, use Node: ${s}`)
  problems.push(...bunTypesProblems(pkg))
  for (const [file, config] of Object.entries(tsconfigs)) {
    problems.push(...tsconfigProblems(file, config))
  }
  return problems
}

/** The settings {@link conventionProblems} reads. */
export type ConventionSettings = Pick<
  typeof OSDLC,
  | 'author'
  | 'baseEngine'
  | 'configPackages'
  | 'nuxtLayers'
  | 'catalog'
  | 'license'
  | 'licenseFiles'
  | 'rootLintConfig'
>

/**
 * The convention problems of one package.
 *
 * - `dir`: the package's directory name, such as `typed-git`.
 * - `files`: its files, relative to it.
 * - `tsconfigs`: its parsed tsconfig files, by file name.
 * - `readme`, `changelog` (null when none) and `gitignore` (null when none):
 *   file texts.
 * - `guide`: the text of each of its {@link guidePages}, by path.
 * - `catalog`: the pnpm catalog.
 * - `engines`: the `engines.node` of each workspace package, by name.
 * - `settings`: the repository's settings, osdlc's by default.
 */
export function conventionProblems({
  dir,
  pkg,
  files,
  tsconfigs,
  readme,
  changelog,
  gitignore,
  guide = {},
  catalog,
  engines,
  settings = OSDLC,
}: {
  dir: string
  pkg: PackageJson
  files: string[]
  tsconfigs: Record<string, Tsconfig>
  readme: string
  changelog: string | null
  gitignore: string | null
  guide?: Record<string, string>
  catalog: Record<string, string>
  engines: Record<string, string>
  settings?: ConventionSettings
}): string[] {
  const config = settings.configPackages.includes(dir)
  const layer = settings.nuxtLayers.includes(dir)
  const problems: string[] = [
    ...authorProblems(pkg, settings.author),
    ...docsProblems(files),
    ...guideProblems(guide),
    ...changelogProblems(pkg.name!, changelog),
    ...readmeProblems(pkg.name!, readme, settings.license, settings.licenseFiles),
    ...gitignoreProblems(gitignore),
    ...(settings.catalog ? catalogProblems(pkg, catalog) : []),
  ]
  const lintConfig =
    settings.rootLintConfig === null ? null : posix.basename(settings.rootLintConfig)
  if (lintConfig !== null && files.includes(lintConfig)) {
    problems.push(
      `${lintConfig}: delete it; the one at the repository root applies to every package`,
    )
  }
  if (config) problems.push(...configPackageProblems(pkg, files))
  else if (layer) {
    problems.push(
      ...enginesProblems(pkg, engines, settings.baseEngine),
      ...layerScriptProblems(pkg),
      ...layerManifestProblems(pkg, files),
    )
  } else {
    problems.push(
      ...enginesProblems(pkg, engines, settings.baseEngine),
      ...scriptProblems(pkg, files),
      ...layoutProblems(files, tsconfigs),
    )
  }
  return problems
}

/**
 * A `.d.ts` line that exports something. tsc writes `export {};` for a module
 * with no exports, so that line alone does not count.
 */
export const DECLARES_EXPORT = /^export (?!\{\s*\};?\s*$)/m

/** The package.json fields the clean-consumer probe reads. */
export type ProbedPackage = PackageJson & {
  name: string
  main?: string
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

/** The specifiers a consumer can load: `name` plus each `exports` subpath, or
 * `name` alone for a `main`-only package. Pattern subpaths are skipped, and so
 * is a subpath set to null, which `exports` closes on purpose. */
export function entryPoints(pkg: ProbedPackage): string[] {
  // Node reads a null `exports` as none.
  if (pkg.exports === undefined || pkg.exports === null) return pkg.main ? [pkg.name] : []
  if (typeof pkg.exports === 'string') return [pkg.name]
  const targets = pkg.exports as Record<string, unknown>
  const keys = Object.keys(targets)
  if (!keys.some((k) => k.startsWith('.'))) return [pkg.name] // conditions only
  return keys
    .filter((k) => !k.includes('*') && k !== './package.json' && targets[k] !== null)
    .map((k) => (k === '.' ? pkg.name : `${pkg.name}/${k.slice(2)}`))
}

/** The peers `peerDependenciesMeta` marks optional, as `name@range`. npm
 * installs the other peers but not these. */
export function optionalPeers(pkg: ProbedPackage): string[] {
  return Object.entries(pkg.peerDependenciesMeta ?? {})
    .filter(([, m]) => m.optional === true)
    .map(([name]) => `${name}@${pkg.peerDependencies?.[name] ?? '*'}`)
}

/** The bare package name of `name@range`. */
export const peerName = (spec: string): string => spec.slice(0, spec.lastIndexOf('@'))

const STYLESHEET_TARGET = /^\.\/dist\/[^*]+\.css$/

/** The `exports` keys that name a stylesheet: every `./*.css` key. */
function stylesheetKeys(exportsField: unknown): string[] {
  if (exportsField === null || typeof exportsField !== 'object') return []
  return Object.keys(exportsField).filter((k) => k.startsWith('./') && k.endsWith('.css'))
}

/** The stylesheet exports whose target is one `./dist/*.css` file. attw skips
 * them: a stylesheet is a file a tool reads, not a module, so it has no types. */
export function stylesheetEntries(exportsField: unknown): string[] {
  const exports = exportsField as Record<string, unknown>
  return stylesheetKeys(exportsField).filter((k) => {
    const target = exports[k]
    return typeof target === 'string' && STYLESHEET_TARGET.test(target)
  })
}

/** A `./*.css` export whose target is not one `./dist/<name>.css` file, such
 * as a conditions object, a pattern or a path outside `dist`. */
export function stylesheetProblems(exportsField: unknown): string[] {
  const good = new Set(stylesheetEntries(exportsField))
  return stylesheetKeys(exportsField)
    .filter((k) => !good.has(k))
    .map((k) => `exports["${k}"] must be a "./dist/<name>.css" path`)
}

const SCHEMA_PATH = /^\.\/schemas\/[^/*]+\.json$/

/** Every string in an `exports` target: the target itself, or each one under its conditions. */
const targetPaths = (target: unknown): string[] =>
  typeof target === 'string'
    ? [target]
    : target !== null && typeof target === 'object'
      ? Object.values(target).flatMap(targetPaths)
      : []

/** What is wrong with the package's JSON Schemas. A schema export is any key
 * or target under `./schemas/`, and it must be the plain
 * `"./schemas/<name>.json": "./schemas/<name>.json"`. Every file the tarball
 * ships under `schemas/` must be a `<name>.json` with that export, and every
 * such export must name a file the tarball ships. */
export function schemaProblems(exportsField: unknown, packedFiles: string[]): string[] {
  const problems: string[] = []
  const good = new Set<string>()
  if (exportsField !== null && typeof exportsField === 'object') {
    for (const [key, target] of Object.entries(exportsField)) {
      const underSchemas = [key, ...targetPaths(target)].some((p) => p.startsWith('./schemas/'))
      if (!underSchemas) continue
      if (SCHEMA_PATH.test(key) && target === key) good.add(key.slice(2))
      else problems.push(`exports["${key}"] must be "./schemas/<name>.json", aimed at itself`)
    }
  }
  for (const f of packedFiles.filter((f) => f.startsWith('schemas/'))) {
    if (!SCHEMA_PATH.test(`./${f}`)) {
      problems.push(`the tarball ships ${f}; schemas/ holds only <name>.json files`)
    } else if (!good.has(f)) {
      problems.push(`the tarball ships ${f} with no export; add "./${f}": "./${f}"`)
    }
  }
  for (const f of good) {
    if (!packedFiles.includes(f)) {
      problems.push(
        `exports["./${f}"] names a file the tarball does not ship; list schemas/ in "files"`,
      )
    }
  }
  return problems
}
