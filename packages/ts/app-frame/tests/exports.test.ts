// The package shape and the stability tier. The shape is the Nuxt layer shape: source ships, `main`
// is the layer config and there is no `exports` map. Every public file and every exported name
// carries `@experimental`, and the README says so. Every exported name also has a description, since
// the doc comments are the API reference.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const root = join(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, any>

describe('the layer manifest', () => {
  test('is loaded by path, from nuxt.config.ts', () => {
    expect(pkg.main).toBe('./nuxt.config.ts')
    expect(pkg.exports).toBeUndefined()
    expect(pkg.private).toBeUndefined()
    expect(pkg.publishConfig).toEqual({ access: 'public' })
  })

  test('has the host as peers and none of them as a dependency', () => {
    for (const name of ['nuxt', 'vue', '@nuxt/ui', 'tailwindcss']) {
      expect(pkg.peerDependencies[name], name).toBeDefined()
      expect(pkg.dependencies?.[name], name).toBeUndefined()
    }
  })

  test('the Tauri plugins are optional peers', () => {
    for (const name of Object.keys(pkg.peerDependencies).filter((n) =>
      n.startsWith('@tauri-apps/'),
    )) {
      expect(pkg.peerDependenciesMeta[name], name).toEqual({ optional: true })
    }
  })

  test('lists what ships and keeps tests, examples and stories out', () => {
    expect(pkg.files).toContain('nuxt.config.ts')
    expect(pkg.files).toContain('app/')
    for (const entry of pkg.files as string[]) {
      expect(entry).not.toMatch(/^(tests?|examples|stories|\.storybook|playground)\b/)
    }
  })

  test('has a shipped file for every `files` entry', () => {
    const present = new Set(readdirSync(root))
    for (const entry of pkg.files as string[]) {
      expect(present.has(entry.split('/')[0]!), entry).toBe(true)
    }
  })

  test('names no `file:`, `link:` or `workspace:` range outside the workspace dependencies', () => {
    for (const group of ['peerDependencies'] as const) {
      for (const [name, range] of Object.entries(pkg[group] ?? {})) {
        expect(range, name).not.toMatch(/^(file|link|workspace):/)
      }
    }
  })
})

/** Every source file that holds a public export, as a path relative to the package. */
function publicFiles(): string[] {
  const files: string[] = []
  const scan = (dir: string, keep: (f: string) => boolean) => {
    for (const file of readdirSync(join(root, dir)).filter(keep)) files.push(`${dir}/${file}`)
  }
  scan('app/components', (f) => f.endsWith('.vue'))
  scan('app/composables', (f) => f.endsWith('.ts'))
  scan('app/utils', (f) => f.endsWith('.ts'))
  scan('src', (f) => f.endsWith('.ts'))
  return files
}

/** A Vue file with all but its scripts blanked, so that every line keeps its number. */
function scriptsOf(vue: string): string {
  const { script, scriptSetup } = parse(vue).descriptor
  let out = vue.replace(/[^\n]/g, ' ')
  for (const block of [script, scriptSetup]) {
    if (!block) continue
    const { start, end } = block.loc
    out = out.slice(0, start.offset) + block.content + out.slice(end.offset)
  }
  return out
}

interface ExportedDeclaration {
  /** Where it is and what it is called, for a failure message. */
  at: string
  /** The words of its doc comment before the first tag. */
  description: string
  /** The names of the tags in its doc comment. */
  tags: string[]
}

/** Every declaration that `source` exports, with what the doc comment right above it says. */
function exportedDeclarations(file: string, source: string): ExportedDeclaration[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  return ast.statements.flatMap((statement) => {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
    if (!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return []
    const start = statement.getStart(ast)
    const line = ast.getLineAndCharacterOfPosition(start).line + 1
    const above = ts.getJSDocCommentsAndTags(statement).filter(ts.isJSDoc).at(-1)
    // TypeScript takes a comment from any distance, so a file's header would pass for the doc
    // comment of its first export. Only one line break may stand between the two.
    const doc = above && /^[^\S\n]*\n?[^\S\n]*$/.test(source.slice(above.end, start)) ? above : null
    return [
      {
        at: `${file}:${line} ${source.slice(start).split('\n')[0]}`,
        description: ts.getTextOfJSDocComment(doc?.comment) ?? '',
        tags: (doc?.tags ?? []).map((tag) => tag.tagName.text),
      },
    ]
  })
}

/** Whether a description says something in words. An inline `{@link x}` alone does not. */
function isDescribed(description: string): boolean {
  return /\p{L}{3}/u.test(description.replace(/\{@[^}]*\}/g, ''))
}

describe('the stability tier', () => {
  test('every public file is tagged @experimental', () => {
    const files = publicFiles()
    expect(files.length).toBeGreaterThan(100)
    for (const file of files) {
      expect(readFileSync(join(root, file), 'utf8'), file).toContain('@experimental')
    }
  })

  const declarations = publicFiles().flatMap((file) => {
    const source = readFileSync(join(root, file), 'utf8')
    return exportedDeclarations(file, file.endsWith('.vue') ? scriptsOf(source) : source)
  })

  test('the exported names are found, those in a Vue file included', () => {
    expect(declarations.length).toBeGreaterThan(600)
    expect(declarations.some(({ at }) => at.includes('.vue:'))).toBe(true)
  })

  test('every exported name has @experimental in its doc comment', () => {
    const untagged = declarations.filter(({ tags }) => !tags.includes('experimental'))
    expect(untagged.map(({ at }) => at)).toEqual([])
  })

  test('every exported name has a description, not only the tag', () => {
    const bare = declarations.filter(({ description }) => !isDescribed(description))
    expect(bare.map(({ at }) => at)).toEqual([])
  })

  test('only words before the first tag, right above the export, are its description', () => {
    const described = (source: string) =>
      exportedDeclarations('a.ts', source).map(({ description }) => isDescribed(description))
    expect(described('/** Splits a note. @experimental */\nexport const a = 1')).toEqual([true])
    expect(described('/**\n * Wraps {@link b}.\n */\nexport function a() {}')).toEqual([true])
    for (const doc of [
      '',
      '// Splits a note.',
      '/** @experimental */',
      '/**\n * @experimental Splits a note.\n */',
      '/** {@link b} @experimental */',
      '/** Splits a note. */\n/** @experimental */',
      '/** Splits a note. */\nconst b = 1',
      '/** Splits a note. */\n',
      '/** Splits a note. */\n// Not a doc comment.',
    ]) {
      expect(described(`${doc}\nexport interface A {}`), doc).toEqual([false])
    }
  })

  test('the README says every export is experimental and lists no stable one', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    const section = readme.split('## Stability')[1]!.split('\n## ')[0]!
    expect(section).toContain('every public export is experimental')
    expect(section).not.toContain('The stable exports')
  })
})

/** Markdown without its fenced code, where `](` need not be a link. */
function withoutFences(markdown: string): string {
  return markdown.replace(/^[ \t]*(`{3,}|~{3,})[^]*?^[ \t]*\1/gm, '')
}

describe('the shipped docs', () => {
  const pages = [
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    ...readdirSync(join(root, 'docs'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.md'))
      .map((file) => join('docs', file)),
  ]

  test('every relative link leads to a file of this package', () => {
    expect(pages.length).toBeGreaterThan(3)
    const broken = pages.flatMap((page) =>
      [...withoutFences(readFileSync(join(root, page), 'utf8')).matchAll(/\]\(([^)\s]*)/g)]
        .map((match) => match[1]!)
        .filter((href) => !/^(https?:|mailto:|#)/.test(href))
        .filter((href) => {
          // A link into another package breaks in the tarball, so it has to be a full URL.
          const target = join(root, dirname(page), href.split('#')[0]!)
          return relative(root, target).startsWith('..') || !existsSync(target)
        })
        .map((href) => `${page}: ${href}`),
    )
    expect(broken).toEqual([])
  })
})

describe('declared dependencies', () => {
  test('every bare import under app/ and src/ is a dependency or a peer', () => {
    const declared = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ])
    // Resolved by Nuxt or the host build, not installed from npm.
    const virtual = new Set(['#imports', '#components', '#app', '#build', 'nuxt', 'vue'])
    const missing = new Set<string>()
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? walk(join(dir, e.name))
          : /\.(ts|vue)$/.test(e.name)
            ? [join(dir, e.name)]
            : [],
      )
    for (const file of [...walk(join(root, 'app')), ...walk(join(root, 'src'))]) {
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(
        /^(?:\s*(?:import|export)\b[^'"\n]*?|\s*\})\s*from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm,
      )) {
        const spec = m[1] ?? m[2]!
        if (/^[.#]/.test(spec)) continue
        if (spec.startsWith('node:')) continue
        const name = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0]!
        if (!declared.has(name) && !virtual.has(name)) missing.add(name)
      }
    }
    expect([...missing]).toEqual([])
  })
})

describe('the default app config', () => {
  test('supplies a product name, so a host without one still renders', () => {
    const src = readFileSync(join(root, 'app/app.config.ts'), 'utf8')
    expect(src).toContain("product: { name: 'App' }")
  })
})
