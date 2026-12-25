// The package shape and the stability tier. The shape is the Nuxt layer shape: source ships, `main`
// is the layer config and there is no `exports` map. Every public file and every exported name in
// a `.ts` file carries `@experimental`, and the README says so. Every exported name in a `.ts` file
// also has a description, because the doc comments are the API reference.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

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

  test('names no `file:` or `link:` range', () => {
    for (const group of ['dependencies', 'peerDependencies'] as const) {
      for (const [name, range] of Object.entries(pkg[group] ?? {})) {
        expect(range, name).not.toMatch(/^(file|link):/)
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
  scan('app/components', (f) => f.endsWith('.vue') || f.endsWith('.ts'))
  scan('app/composables', (f) => f.endsWith('.ts'))
  scan('app/utils', (f) => f.endsWith('.ts'))
  scan('src', (f) => f === 'index.ts')
  return files
}

const EXPORT = /^export\s+(declare\s+)?(async\s+)?(function|const|let|interface|type|class|enum)\b/

/** The doc comment that ends on the line above `lines[index]`, or `''` when there is none. */
function docCommentAbove(lines: readonly string[], index: number): string {
  let start = index - 1
  if (!lines[start]?.trimEnd().endsWith('*/')) return ''
  while (start > 0 && !lines[start]!.trimStart().startsWith('/*')) {
    if (!lines[start]!.trimStart().startsWith('*')) return ''
    start -= 1
  }
  return lines[start]!.trimStart().startsWith('/**') ? lines.slice(start, index).join('\n') : ''
}

/**
 * Whether a doc comment has words before its first block tag. A scoped package name such as
 * `@osdlc/ui` is not a tag, and an inline tag such as `{@link split}` is not a word.
 */
function isDescribed(doc: string): boolean {
  const text = doc.replace(/^\s*\/\*\*|\*\/\s*$|^\s*\*/gm, '')
  const description = text.split(/(?:^|\s)@[a-z]+(?![\w/-])/i)[0]!
  return /[a-z]{3}/i.test(description.replace(/\{@[^}]*\}/g, ''))
}

/** Every exported declaration of the public `.ts` files, with the doc comment above it. */
function exportedDeclarations(): { at: string; doc: string }[] {
  return publicFiles()
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => {
      const lines = readFileSync(join(root, file), 'utf8').split('\n')
      return lines.flatMap((line, index) =>
        EXPORT.test(line)
          ? [{ at: `${file}:${index + 1} ${line}`, doc: docCommentAbove(lines, index) }]
          : [],
      )
    })
}

describe('the stability tier', () => {
  test('every public file is tagged @experimental', () => {
    const files = publicFiles()
    expect(files.length).toBeGreaterThan(35)
    for (const file of files) {
      expect(readFileSync(join(root, file), 'utf8'), file).toContain('@experimental')
    }
  })

  const declarations = exportedDeclarations()

  test('the exported names in .ts files are found', () => {
    expect(declarations.length).toBeGreaterThan(75)
  })

  test('every exported name in a .ts file has @experimental in its doc comment', () => {
    for (const { at, doc } of declarations) expect(doc, at).toContain('@experimental')
  })

  test('every exported name in a .ts file has a description, not only the tag', () => {
    const bare = declarations.filter(({ doc }) => !isDescribed(doc)).map(({ at }) => at)
    expect(bare).toEqual([])
  })

  test('an export takes only the doc comment right above it', () => {
    const doc = ['/**', ' * Matches `**/*.css`.', ' * @experimental', ' */']
    expect(docCommentAbove([...doc, 'export const a = 1'], 4)).toBe(doc.join('\n'))
    expect(docCommentAbove([...doc, 'const a = /\\s*/', 'export const b = 1'], 5)).toBe('')
    expect(docCommentAbove(['/* @experimental */', 'export const a = 1'], 1)).toBe('')
    expect(docCommentAbove(['export const a = 1'], 0)).toBe('')
  })

  test('a doc comment that holds only tags is not a description', () => {
    for (const doc of [
      '/** @experimental */',
      '/**\n * @experimental\n */',
      '/**\n * @experimental Text of the tag.\n */',
      '/** - @experimental */',
      '/** {@link split} @experimental */',
    ]) {
      expect(isDescribed(doc), doc).toBe(false)
    }
    for (const doc of [
      '/** Splits a note. @experimental */',
      '/**\n * Wraps {@link split}.\n *\n * @experimental\n */',
      '/**\n * @osdlc/markdown-editor commands.\n *\n * @experimental\n */',
    ]) {
      expect(isDescribed(doc), doc).toBe(true)
    }
  })

  test('the README says every export is experimental and lists no stable one', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    const section = readme.split('## Stability')[1]!.split('\n## ')[0]!
    expect(section).toContain('every public export is experimental')
    expect(section).not.toContain('The stable exports')
  })
})
