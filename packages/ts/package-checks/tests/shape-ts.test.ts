import { strict as assert } from 'node:assert'

import { test } from 'vitest'

import { OSDLC, section, shapeTs } from '@osdlc/package-checks'

const {
  authorProblems,
  bunConditions,
  bunScripts,
  catalogProblems,
  changelogProblems,
  configPackageProblems,
  conventionProblems,
  DECLARES_EXPORT,
  docsProblems,
  enginesProblems,
  entryPoints,
  gitignoreProblems,
  guidePages,
  guideProblems,
  layoutProblems,
  optionalPeers,
  packedManifestProblems,
  parseCatalog,
  parseJsonc,
  peerName,
  readmeProblems,
  schemaProblems,
  scriptProblems,
  shapeProblems,
  shippedSource,
  shippedSourceMaps,
  stylesheetEntries,
  stylesheetProblems,
  tsconfigProblems,
} = shapeTs

const good = {
  pkg: {
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    scripts: { build: 'tsc -p tsconfig.build.json', test: 'vitest run' },
    devDependencies: { vitest: '^5' },
  },
  packedFiles: ['dist/index.js', 'dist/index.d.ts', 'README.md', 'hosted.d.ts'],
  tsconfigs: { 'tsconfig.json': { compilerOptions: { paths: { '@x/self': ['./index.ts'] } } } },
}

test('a package in the shape has no problems', () => {
  assert.deepEqual(shapeProblems(good), [])
})

test('a bun export condition fails, at any depth', () => {
  assert.deepEqual(bunConditions({ '.': { bun: './index.ts', default: './dist/index.js' } }), [
    'exports["."].bun',
  ])
  assert.deepEqual(bunConditions({ bun: './index.ts', default: './dist/index.js' }), [
    'exports.bun',
  ])
  assert.deepEqual(bunConditions('./dist/index.js'), [])
  assert.equal(
    shapeProblems({ ...good, pkg: { ...good.pkg, exports: { '.': { bun: './i.ts' } } } }).length,
    1,
  )
})

test('shipped TypeScript source fails, a .d.ts does not', () => {
  assert.deepEqual(shippedSource(['index.ts', 'src/a.mts', 'x.tsx', 'dist/a.d.ts', 'b.d.mts']), [
    'index.ts',
    'src/a.mts',
    'x.tsx',
  ])
  assert.equal(
    shapeProblems({ ...good, packedFiles: [...good.packedFiles, 'src/index.ts'] }).length,
    1,
  )
})

test('a shipped source map fails', () => {
  assert.deepEqual(
    shippedSourceMaps(['dist/a.js', 'dist/a.d.ts', 'dist/a.d.ts.map', 'dist/a.js.map']),
    ['dist/a.d.ts.map', 'dist/a.js.map'],
  )
})

test('a script that invokes bun fails', () => {
  assert.deepEqual(
    bunScripts({ test: 'bun test', build: 'tsc', t2: 'tsc && bun run x', t3: 'bunx foo' }),
    ['test: bun test', 't2: tsc && bun run x', 't3: bunx foo'],
  )
  assert.deepEqual(
    bunScripts({ build: 'tsc', clean: 'rimraf bundle', smoke: 'node tests/smoke.mjs' }),
    [],
  )
  const pkg = { ...good.pkg, scripts: { test: 'bun test && npm run test:node' } }
  assert.equal(shapeProblems({ ...good, pkg }).length, 1)
})

test('@types/bun fails', () => {
  const pkg = { ...good.pkg, devDependencies: { '@types/bun': '^1' } }
  assert.equal(shapeProblems({ ...good, pkg }).length, 1)
})

test('customConditions, a sibling path and bun types in a tsconfig fail', () => {
  assert.equal(tsconfigProblems('t.json', { compilerOptions: { customConditions: [] } }).length, 1)
  assert.equal(
    tsconfigProblems('t.json', { compilerOptions: { customConditions: null } }).length,
    1,
  )
  assert.equal(
    tsconfigProblems('t.json', { compilerOptions: { paths: { '@x/lib': ['../lib/index.ts'] } } })
      .length,
    1,
  )
  assert.equal(
    tsconfigProblems('t.json', { compilerOptions: { types: ['node', 'bun'] } }).length,
    1,
  )
  assert.deepEqual(tsconfigProblems('t.json', { compilerOptions: { types: ['node'] } }), [])
  assert.deepEqual(tsconfigProblems('t.json', {}), [])
})

test('parseJsonc reads comments, trailing commas and slashes in strings', () => {
  const text = `{
    // a line comment
    "a": "http://x", /* a block */
    "b": [1, 2,],
  }`
  assert.deepEqual(parseJsonc(text), { a: 'http://x', b: [1, 2] })
})

test('parseJsonc leaves commas inside strings alone and throws on unterminated input', () => {
  assert.deepEqual(parseJsonc('{"a": "x,}", "b": "[1,]",}'), { a: 'x,}', b: '[1,]' })
  // These used to loop forever.
  assert.throws(() => parseJsonc('{"a": "never closed'), SyntaxError)
  assert.throws(() => parseJsonc('{"a": 1 /* never closed'), /unterminated block comment/)
})

test('parseJsonc strips a BOM and refuses a comma with no value before it', () => {
  assert.deepEqual(parseJsonc('\uFEFF{"a": 1}'), { a: 1 })
  assert.throws(() => parseJsonc('[,]'), SyntaxError)
  assert.throws(() => parseJsonc('{"a": 1,,}'), SyntaxError)
})

// ---------------------------------------------------------------------------
// Conventions

const README = `# @osdlc/app

## Install

\`\`\`sh
npm install @osdlc/app
\`\`\`

## Licence

\`MIT OR Apache-2.0\`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
`

const FILES = [
  'src/index.ts',
  'tests/smoke.mjs',
  'tests/index.test.ts',
  'examples/readme.test.ts',
  'vitest.config.ts',
  'docs/planning/README.md',
  'docs/planning/decisions/D-01.md',
  'README.md',
]

const code = {
  dir: 'app',
  pkg: {
    name: '@osdlc/app',
    author: 'sksizer',
    engines: { node: '>=22' },
    dependencies: { '@osdlc/lib': 'workspace:^' },
    devDependencies: { vitest: 'catalog:' },
    scripts: {
      typecheck: 'tsc --noEmit && tsc -p tsconfig.build.json --noEmit',
      smoke: 'node tests/smoke.mjs',
    },
  },
  files: FILES,
  tsconfigs: { 'tsconfig.build.json': { compilerOptions: { rootDir: 'src' }, include: ['src'] } },
  readme: README,
  changelog: '# @osdlc/app\n\n## 1.0.0\n',
  gitignore: 'node_modules/\ndist/\ncoverage/\n',
  catalog: { vitest: '^5.0.5' },
  engines: { '@osdlc/lib': '>=22' },
}

test('a code package that keeps the conventions has no problems', () => {
  assert.deepEqual(conventionProblems(code), [])
})

test('P1: the author must be sksizer', () => {
  assert.deepEqual(authorProblems({ author: 'sksizer' }), [])
  assert.equal(authorProblems({ author: 'SK Sizer' }).length, 1)
  assert.equal(authorProblems({}).length, 1)
})

test('P2: engines.node is a subset of >=22 and of every workspace dependency', () => {
  const typedGit = '^22.22.2 || ^24.15.0 || >=26.0.0'
  assert.deepEqual(enginesProblems({ engines: { node: '>=22' } }, {}), [])
  assert.deepEqual(enginesProblems({ engines: { node: typedGit } }, {}), [])
  assert.equal(enginesProblems({}, {}).length, 1, 'missing')
  assert.equal(enginesProblems({ engines: { node: '>=20' } }, {}).length, 1, 'wider than the base')
  const dependent = {
    engines: { node: '>=22' },
    dependencies: { '@osdlc/typed-git': 'workspace:^' },
  }
  const [problem] = enginesProblems(dependent, { '@osdlc/typed-git': typedGit })
  assert.match(problem!, /wider than @osdlc\/typed-git's/)
  assert.match(problem!, /set it to \^22\.22\.2/)
  assert.deepEqual(
    enginesProblems(
      { ...dependent, engines: { node: typedGit } },
      { '@osdlc/typed-git': typedGit },
    ),
    [],
  )
  // A peer or optional dependency counts too; a third-party one has no entry.
  const peer = { engines: { node: '>=22' }, peerDependencies: { '@osdlc/typed-git': '^0' } }
  assert.equal(enginesProblems(peer, { '@osdlc/typed-git': typedGit }).length, 1)
  assert.deepEqual(
    enginesProblems({ engines: { node: '>=22' }, dependencies: { zod: '1' } }, {}),
    [],
  )
})

test('P3 and P4: the typecheck and smoke scripts, and the smoke file', () => {
  assert.deepEqual(scriptProblems(code.pkg, FILES), [])
  const noBuild = { ...code.pkg, scripts: { ...code.pkg.scripts, typecheck: 'tsc --noEmit' } }
  assert.match(scriptProblems(noBuild, FILES)[0]!, /scripts\.typecheck/)
  const noScript = { ...code.pkg, scripts: { typecheck: code.pkg.scripts.typecheck } }
  assert.match(scriptProblems(noScript, FILES)[0]!, /scripts\.smoke/)
  assert.match(scriptProblems(code.pkg, ['src/index.ts'])[0]!, /tests\/smoke\.mjs is missing/)
})

test('P3: a package with a .vue file under src/ typechecks with vue-tsc', () => {
  const files = [...FILES, 'src/Button.vue']
  const vueTsc = 'vue-tsc --noEmit && vue-tsc -p tsconfig.build.json --noEmit'
  const withVueTsc = { ...code.pkg, scripts: { ...code.pkg.scripts, typecheck: vueTsc } }
  assert.deepEqual(scriptProblems(withVueTsc, files), [])
  // tsc skips a .vue file, so it would pass without checking the components.
  assert.match(scriptProblems(code.pkg, files)[0]!, /set it to "vue-tsc --noEmit && vue-tsc/)
  // A .vue file outside src/ is not source, so tsc stays the rule.
  assert.deepEqual(scriptProblems(code.pkg, [...FILES, 'examples/Demo.vue']), [])
  assert.match(scriptProblems(withVueTsc, FILES)[0]!, /set it to "tsc --noEmit && tsc/)
})

test('P5: TypeScript at the package root, and a build that does not root at src, fail', () => {
  assert.deepEqual(layoutProblems(FILES, code.tsconfigs), [])
  assert.deepEqual(layoutProblems([...FILES, 'vitest.config.ts'], code.tsconfigs), [])
  assert.match(
    layoutProblems([...FILES, 'index.ts'], code.tsconfigs)[0]!,
    /index\.ts sits at the package root/,
  )
  assert.equal(layoutProblems([...FILES, 'a.mts'], code.tsconfigs).length, 1)
  assert.equal(
    layoutProblems(
      FILES.filter((f) => f !== 'src/index.ts'),
      code.tsconfigs,
    ).length,
    1,
    'no src',
  )
  const rooted = { 'tsconfig.build.json': { compilerOptions: { rootDir: '.' }, include: ['*.ts'] } }
  assert.equal(layoutProblems(FILES, rooted).length, 2)
})

test('P6: a test under src/ fails', () => {
  assert.match(
    layoutProblems([...FILES, 'src/a.test.ts'], code.tsconfigs)[0]!,
    /src\/a\.test\.ts is a test under src/,
  )
  assert.equal(layoutProblems([...FILES, 'src/cli/b.spec.ts'], code.tsconfigs).length, 1)
})

test('P7: examples/ needs a *.test.ts', () => {
  const without = FILES.filter((f) => f !== 'examples/readme.test.ts')
  assert.match(layoutProblems(without, code.tsconfigs)[0]!, /examples\/ has no \*\.test\.ts/)
  assert.equal(layoutProblems([...without, 'examples/doors.ts'], code.tsconfigs).length, 1)
})

test('P8: docs/ holds only planning/, with a README, and guide/', () => {
  assert.deepEqual(docsProblems(FILES), [])
  assert.deepEqual(docsProblems(['src/index.ts']), [])
  assert.deepEqual(docsProblems([...FILES, 'docs/guide/getting-started.md']), [])
  assert.deepEqual(docsProblems(['docs/guide/getting-started.md']), [])
  assert.match(
    docsProblems([...FILES, 'docs/decisions/D-01.md'])[0]!,
    /docs\/decisions is outside docs\/planning/,
  )
  assert.match(
    docsProblems(['docs/planning/decisions/D-01.md'])[0]!,
    /docs\/planning\/README\.md is missing/,
  )
})

test('P8: each page in docs/guide/ has a title', () => {
  const page = 'docs/guide/a.md'
  const problems = (text: string): string[] => guideProblems({ [page]: text })
  assert.deepEqual(problems('---\ntitle: A\n---\n\nText.\n'), [])
  assert.deepEqual(problems('---\r\ndescription: x\r\ntitle: "A: b"\r\n---\r\n'), [])
  for (const text of [
    '# A\n',
    '',
    '---\n---\n',
    '---\ndescription: x\n---\n',
    '---\ntitle:\n---\n',
    '---\ntitle: 2026\n---\n',
    '# A\n\n---\ntitle: not frontmatter\n---\n',
  ])
    assert.match(problems(text).join(), /docs\/guide\/a\.md has no title/, JSON.stringify(text))
  assert.match(problems('---\ntitle: a: b\n---\n').join(), /a\.md has frontmatter that is not YAML/)
  // Removing the title fails the package as a whole.
  assert.deepEqual(conventionProblems({ ...code, guide: { [page]: '---\ntitle: A\n---\n' } }), [])
  assert.equal(conventionProblems({ ...code, guide: { [page]: '# A\n' } }).length, 1)
})

test('the guide pages are the markdown the site publishes', () => {
  assert.deepEqual(
    guidePages([
      'README.md',
      'docs/planning/README.md',
      'docs/guide/a.md',
      'docs/guide/b/c.mdx',
      'docs/guide/_part.md',
      'docs/guide/images/a.png',
      'docs/guide/Demo.vue',
    ]),
    ['docs/guide/a.md', 'docs/guide/b/c.mdx'],
  )
})

test('P9: the CHANGELOG title is the package name', () => {
  assert.deepEqual(changelogProblems('@osdlc/app', '# @osdlc/app\n'), [])
  assert.deepEqual(changelogProblems('@osdlc/app', null), [])
  assert.match(changelogProblems('@osdlc/app', '# Changelog\n')[0]!, /start it "# @osdlc\/app"/)
})

test('P10: the README has Install and Licence sections', () => {
  assert.deepEqual(readmeProblems('@osdlc/app', README), [])
  assert.deepEqual(section('# T\n\n## A\nx\n\n## B\ny\n', 'A'), 'x\n')
  assert.equal(section('```\n## A\n```\n', 'A'), null, 'a fenced heading is not a section')
  assert.match(readmeProblems('@osdlc/app', '# x\n')[0]!, /no "## Install" section/)
  assert.equal(readmeProblems('@osdlc/app', '# x\n').length, 2)
  const license = README.replace('## Licence', '## License')
  assert.match(readmeProblems('@osdlc/app', license)[0]!, /no "## Licence" section/)
  const bare = README.replace(
    ' See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).',
    '',
  )
  assert.equal(readmeProblems('@osdlc/app', bare).length, 2)
  const other = README.replace('npm install @osdlc/app', 'npm install @osdlc/other')
  assert.match(readmeProblems('@osdlc/app', other)[0]!, /does not show `npm install @osdlc\/app`/)
})

test('P11: .gitignore lists node_modules/, dist/ and coverage/', () => {
  assert.deepEqual(gitignoreProblems('node_modules/\ndist/\ncoverage/\n.readme-*/\n'), [])
  assert.deepEqual(gitignoreProblems('node_modules/\ndist/\n'), [
    '.gitignore does not list coverage/',
  ])
  assert.equal(gitignoreProblems(null).length, 1)
})

test('P13: a cataloged third-party dependency is written catalog:', () => {
  const catalog = { vitest: '^5.0.5', zod: '4.4.3' }
  assert.deepEqual(catalogProblems({ devDependencies: { vitest: 'catalog:' } }, catalog), [])
  assert.match(
    catalogProblems({ devDependencies: { vitest: '^5.0.5' } }, catalog)[0]!,
    /write "catalog:"/,
  )
  assert.equal(catalogProblems({ dependencies: { zod: '4.4.3' } }, catalog).length, 1)
  // A peer range is a compatibility statement, not an install.
  assert.deepEqual(catalogProblems({ peerDependencies: { zod: '^4' } }, catalog), [])
  assert.deepEqual(catalogProblems({ dependencies: { other: '1.0.0' } }, catalog), [])
  assert.match(
    catalogProblems({ devDependencies: { other: 'catalog:' } }, catalog)[0]!,
    /has no other/,
  )
  assert.deepEqual(
    parseCatalog(
      "packages:\n  - 'a'\n\ncatalog:\n  '@x/y': ^1.0.0\n  # note\n  zod: 4.4.3\n\nother: 1\n",
    ),
    {
      '@x/y': '^1.0.0',
      zod: '4.4.3',
    },
  )
})

test('P13: the packed manifest has no catalog: or workspace: range', () => {
  assert.deepEqual(
    packedManifestProblems({ dependencies: { a: '^1.0.0' }, devDependencies: { b: '3.9.6' } }),
    [],
  )
  assert.equal(packedManifestProblems({ dependencies: { a: 'workspace:^' } }).length, 1)
  assert.equal(packedManifestProblems({ devDependencies: { a: 'catalog:' } }).length, 1)
})

test('P14: a config package is ESM with exports, sideEffects false and the policy files', () => {
  const pkg = {
    type: 'module',
    exports: { '.': './index.json' },
    sideEffects: false,
    files: ['index.json', 'SECURITY.md', 'CONTRIBUTING.md'],
  }
  const files = ['index.json', 'SECURITY.md', 'CONTRIBUTING.md']
  assert.deepEqual(configPackageProblems(pkg, files), [])
  const without = (key: keyof typeof pkg) =>
    Object.fromEntries(Object.entries(pkg).filter(([k]) => k !== key))
  assert.equal(configPackageProblems(without('type'), files).length, 1)
  assert.equal(configPackageProblems(without('exports'), files).length, 1)
  assert.equal(configPackageProblems(without('sideEffects'), files).length, 1)
  assert.match(configPackageProblems(pkg, ['index.json'])[0]!, /SECURITY\.md is missing/)
  assert.match(
    configPackageProblems({ ...pkg, files: ['index.json'] }, files)[0]!,
    /"files" does not list SECURITY\.md/,
  )
})

test('a config package is exempt from the build, test, src and smoke rules', () => {
  const config = {
    ...code,
    dir: 'tsconfig',
    pkg: {
      name: '@osdlc/tsconfig',
      author: 'sksizer',
      type: 'module',
      exports: { './base': './presets/base.json' },
      sideEffects: false,
      files: ['SECURITY.md', 'CONTRIBUTING.md'],
      scripts: {},
    },
    files: ['presets/base.json', 'SECURITY.md', 'CONTRIBUTING.md', 'README.md'],
    tsconfigs: {},
    engines: {},
    readme: README.replaceAll('@osdlc/app', '@osdlc/tsconfig'),
    changelog: '# @osdlc/tsconfig\n',
    settings: { ...OSDLC, configPackages: ['tsconfig'] },
  }
  assert.deepEqual(conventionProblems(config), [])
  // Not listed as a config package, it is held to the code rules.
  assert.ok(conventionProblems({ ...config, settings: OSDLC }).length > 0)
})

test('the settings change the author, licence, engine and catalog rules', () => {
  const settings = {
    ...OSDLC,
    author: null,
    license: 'MIT',
    licenseFiles: ['LICENSE'],
    baseEngine: '>=20',
    catalog: false,
  }
  const readme = README.replace(
    /## Licence[\s\S]*$/,
    '## Licence\n\nMIT, see [LICENSE](./LICENSE).\n',
  )
  const pkg = {
    ...code.pkg,
    author: 'someone',
    engines: { node: '>=20' },
    devDependencies: { vitest: '^1' },
  }
  assert.deepEqual(
    conventionProblems({ ...code, pkg, readme, catalog: { vitest: '^5' }, engines: {}, settings }),
    [],
  )
  assert.deepEqual(
    conventionProblems({ ...code, pkg, readme, catalog: { vitest: '^5' } }).length > 0,
    true,
  )
})

test('P15: the per-package lint rule follows rootLintConfig', () => {
  const files = [...FILES, '.oxlintrc.json', 'biome.json']
  const none = conventionProblems({ ...code, files, settings: { ...OSDLC, rootLintConfig: null } })
  assert.deepEqual(none, [])
  const biome = conventionProblems({
    ...code,
    files,
    settings: { ...OSDLC, rootLintConfig: 'biome.json' },
  })
  assert.deepEqual(biome, [
    'biome.json: delete it; the one at the repository root applies to every package',
  ])
})

test('P15: a per-package .oxlintrc.json fails', () => {
  const problems = conventionProblems({ ...code, files: [...FILES, '.oxlintrc.json'] })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /\.oxlintrc\.json: delete it/)
})

test('a types-only entry counts only when its .d.ts exports something', () => {
  // tsc's output for a module with no exports.
  assert.equal(DECLARES_EXPORT.test('export {};\n'), false)
  assert.equal(DECLARES_EXPORT.test('export {}\n'), false)
  assert.equal(DECLARES_EXPORT.test('export interface Client {\n  graph(): void\n}\n'), true)
  assert.equal(DECLARES_EXPORT.test('export type { A } from "./a.js";\n'), true)
  assert.equal(DECLARES_EXPORT.test('export declare const x: number;\n'), true)
})

test('entryPoints lists the specifiers a consumer can load', () => {
  assert.deepEqual(entryPoints({ name: 'x' }), [])
  assert.deepEqual(entryPoints({ name: 'x', main: 'index.js' }), ['x'])
  assert.deepEqual(entryPoints({ name: 'x', exports: './dist/index.js' }), ['x'])
  assert.deepEqual(entryPoints({ name: 'x', exports: { types: './a.d.ts', default: './a.js' } }), [
    'x',
  ])
  assert.deepEqual(
    entryPoints({
      name: '@s/x',
      exports: {
        '.': './a.js',
        './fs': './fs.js',
        './*': './dist/*.js',
        './package.json': './package.json',
      },
    }),
    ['@s/x', '@s/x/fs'],
  )
})

test('optionalPeers and peerName read peerDependenciesMeta', () => {
  const pkg = {
    name: 'x',
    peerDependencies: { '@scope/y': '^1', z: '^2' },
    peerDependenciesMeta: {
      '@scope/y': { optional: true },
      z: { optional: false },
      react: { optional: true },
    },
  }
  assert.deepEqual(optionalPeers(pkg), ['@scope/y@^1', 'react@*'])
  assert.deepEqual(optionalPeers({ name: 'x' }), [])
  assert.equal(peerName('@scope/y@^1'), '@scope/y')
  assert.equal(peerName('react@*'), 'react')
})

test('stylesheetProblems flags every ./*.css export not aimed at one ./dist/*.css file', () => {
  const exports = {
    '.': './dist/index.js',
    './tokens.css': './dist/tokens.css',
    './src.css': './src/tokens.css',
    './cond.css': { default: './dist/x.css' },
    './glob.css': './dist/*.css',
  }
  assert.deepEqual(stylesheetEntries(exports), ['./tokens.css'])
  assert.deepEqual(stylesheetProblems(exports), [
    'exports["./src.css"] must be a "./dist/<name>.css" path',
    'exports["./cond.css"] must be a "./dist/<name>.css" path',
    'exports["./glob.css"] must be a "./dist/<name>.css" path',
  ])
  assert.deepEqual(stylesheetProblems('./dist/index.js'), [])
  assert.deepEqual(stylesheetProblems(undefined), [])
})

test('schemaProblems accepts a plain ./schemas/<name>.json export the tarball ships', () => {
  const exports = {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    './schemas/descriptor-1.json': './schemas/descriptor-1.json',
  }
  const packed = ['dist/index.js', 'dist/index.d.ts', 'schemas/descriptor-1.json']
  assert.deepEqual(schemaProblems(exports, packed), [])
  assert.deepEqual(schemaProblems('./dist/index.js', ['dist/index.js']), [])
  assert.deepEqual(schemaProblems(undefined, []), [])
})

test('schemaProblems flags every schema export that is not a plain ./schemas/<name>.json', () => {
  const exports = {
    './schemas/in-dist.json': './dist/in-dist.json',
    './outside.json': './schemas/outside.json',
    './schemas/a.json': './schemas/b.json',
    './schemas/code.json': './schemas/code.js',
    './schemas/x.yaml': './schemas/x.yaml',
    './schemas/*.json': './schemas/*.json',
    './schemas/deep/x.json': './schemas/deep/x.json',
    './schemas/cond.json': { default: './schemas/cond.json' },
    './cond': { types: './dist/cond.d.ts', default: './schemas/cond.json' },
  }
  const problem = (k: string) => `exports["${k}"] must be "./schemas/<name>.json", aimed at itself`
  assert.deepEqual(schemaProblems(exports, []), Object.keys(exports).map(problem))
  // A data file outside schemas/ is not a schema export.
  assert.deepEqual(schemaProblems({ './data/x.json': './data/x.json' }, ['data/x.json']), [])
})

test('schemaProblems holds what the tarball ships under schemas/ to the exports', () => {
  const exports = {
    './schemas/shipped.json': './schemas/shipped.json',
    './schemas/missing.json': './schemas/missing.json',
  }
  assert.deepEqual(
    schemaProblems(exports, ['schemas/shipped.json', 'schemas/extra.json', 'schemas/notes.md']),
    [
      'the tarball ships schemas/extra.json with no export; add "./schemas/extra.json": "./schemas/extra.json"',
      'the tarball ships schemas/notes.md; schemas/ holds only <name>.json files',
      'exports["./schemas/missing.json"] names a file the tarball does not ship; list schemas/ in "files"',
    ],
  )
})

test('a script that invokes bun through sh -c or before a separator fails', () => {
  const scripts = { a: 'sh -c "bun test"', b: 'bun;tsc', c: "sh -c 'bunx x'", d: 'echo `bun x`' }
  assert.equal(bunScripts(scripts).length, 4)
  assert.deepEqual(
    bunScripts({
      a: 'node "bundle.js"',
      b: 'node bun.mjs',
      c: 'x --bun-less',
      d: 'vitest -t "no bun"',
      e: "rimraf 'bun'",
    }),
    [],
  )
})

test('@types/bun fails in every dependency field, for a library and a layer', () => {
  for (const field of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    const pkg = { [field]: { '@types/bun': '^1' } }
    const input = { pkg, packedFiles: ['nuxt.config.ts'], tsconfigs: {} }
    const problems = [`@types/bun is in ${field}; tests run on Vitest under Node`]
    assert.deepEqual(shapeProblems({ ...input, packedFiles: [] }), problems)
    assert.deepEqual(shapeTs.layerShapeProblems(input), problems)
  }
})

test('a tsconfig path is outside the package when it is absolute or above it', () => {
  const at = (target: string) =>
    tsconfigProblems('t.json', { compilerOptions: { paths: { x: [target] } } }).length
  assert.equal(at('/elsewhere/lib/index.ts'), 1)
  assert.equal(at('..'), 1)
  assert.equal(at('./src/../../lib/index.ts'), 1)
  assert.equal(at('..generated/index.ts'), 0, 'a name that starts with two dots')
  assert.equal(at('./src/index.ts'), 0)
  assert.equal(at('${configDir}/../lib/index.ts'), 1)
  assert.equal(at('${configDir}/src/index.ts'), 0)
})

test('the older names of the bun types fail in a tsconfig', () => {
  const at = (type: string) => tsconfigProblems('t.json', { compilerOptions: { types: [type] } })
  for (const type of ['bun', 'bun/test', 'bun-types', '@types/bun'])
    assert.deepEqual(at(type), ['t.json adds the bun types'], type)
  assert.deepEqual(at('bundler-types'), [])
})

test('the README must install this package, not one whose name starts the same', () => {
  const at = (line: string) => readmeProblems('@osdlc/app', README.replace(/npm install .*/, line))
  assert.match(at('npm install @osdlc/app-frame')[0]!, /does not show `npm install @osdlc\/app`/)
  assert.equal(at('npm install @osdlc/app.js').length, 1)
  assert.equal(at('npm install @osdlc/app/x').length, 1)
  for (const line of [
    'npm install @osdlc/app@next',
    'npm install "@osdlc/app@^1" vue',
    'npm install @osdlc/app-frame @osdlc/app',
    'pnpm install @osdlc/app.',
  ])
    assert.deepEqual(at(line), [], line)
})

test('files with CRLF line ends read as with LF', () => {
  const crlf = (text: string) => text.replaceAll('\n', '\r\n')
  assert.deepEqual(readmeProblems('@osdlc/app', crlf(README)), [])
  assert.deepEqual(changelogProblems('@osdlc/app', crlf('# @osdlc/app\n\n## 1.0.0\n')), [])
})

test('a section ends at the next heading outside a fence, whatever the fence holds', () => {
  const inner = '````md\n```sh\n## B\n```\n## C\n````\nend\n'
  assert.equal(section(`## A\n${inner}\n## D\nx\n`, 'A'), inner)
  const tilde = '```\n~~~\n## B\n```\nend\n'
  assert.equal(section(`## A\n${tilde}\n## D\nx\n`, 'A'), tilde)
  // A closing fence has no info string, and its indent does not matter up to three spaces.
  assert.equal(section('```\n```sh\n## A\n  ```\n## A\nx', 'A'), 'x')
  // Inline code that starts a line is not a fence.
  assert.equal(section('```x``` is code\n\n## A\nx', 'A'), 'x')
  assert.equal(section('## A  \nx', 'A'), 'x')
})

test('P13: a comment after `catalog:` does not hide the catalog', () => {
  const text = 'catalog: # shared versions\n  zod: ^4\n'
  assert.deepEqual(parseCatalog(text), { zod: '^4' })
  assert.deepEqual(parseCatalog(text.replaceAll('\n', '\r\n')), { zod: '^4' })
})

test('a dependency named after an Object.prototype member is an ordinary one', () => {
  const dependencies = { constructor: '^1.0.0' }
  assert.deepEqual(catalogProblems({ dependencies }, {}), [])
  assert.deepEqual(enginesProblems({ engines: { node: '>=22' }, dependencies }, {}), [])
})

test('P14: a config package with null exports has none', () => {
  const files = ['SECURITY.md', 'CONTRIBUTING.md']
  assert.deepEqual(
    configPackageProblems({ type: 'module', exports: null, sideEffects: false, files }, files),
    ['exports is missing; map every file a consumer may name'],
  )
})

test('entryPoints leaves out a subpath closed with null, and reads null exports as none', () => {
  const exports = { '.': './a.js', './internal': null, './internal/*': null }
  assert.deepEqual(entryPoints({ name: 'x', exports }), ['x'])
  assert.deepEqual(entryPoints({ name: 'x', main: 'a.js', exports: null }), ['x'])
  assert.deepEqual(entryPoints({ name: 'x', exports: null }), [])
})
