// The package shape and the stability list. The shape is the Nuxt layer shape: source ships, `main`
// is the layer config and there is no `exports` map. The list in the README names the experimental
// files, and the `@experimental` tags in the source must agree with it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const root = join(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, any>

describe('the layer manifest', () => {
  test('is loaded by path, from nuxt.config.ts', () => {
    expect(pkg.main).toBe('./nuxt.config.ts')
    expect(pkg.exports).toBeUndefined()
    expect(pkg.private).toBeUndefined()
  })

  test('has the host as peers and none of them as a dependency', () => {
    for (const name of ['nuxt', 'vue', '@nuxt/ui']) {
      expect(pkg.peerDependencies[name], name).toBeDefined()
      expect(pkg.dependencies?.[name], name).toBeUndefined()
    }
  })

  test('lists what ships and keeps tests, stories and screenshots out', () => {
    expect(pkg.files).toContain('nuxt.config.ts')
    expect(pkg.files).toContain('app/')
    for (const entry of pkg.files as string[]) {
      expect(entry).not.toMatch(/^(tests?|examples|stories|\.storybook)\b/)
    }
    expect(readdirSync(join(root, 'docs'))).toEqual(['guide'])
  })

  test('ships reading.css under a listed directory', () => {
    expect(existsSync(join(root, 'app/assets/css/reading.css'))).toBe(true)
  })

  test('no style sheet leaves a comment open, which would drop the rules after it', () => {
    const dir = join(root, 'app/assets/css')
    const sheets = readdirSync(dir).filter((file) => file.endsWith('.css'))
    expect(sheets).toContain('tokens.css')
    for (const file of sheets) {
      // CSS comments do not nest: a `/*` inside one means the comment before it was never closed.
      for (const [comment] of readFileSync(join(dir, file), 'utf8').matchAll(
        /\/\*[\s\S]*?(?:\*\/|$)/g,
      )) {
        expect(comment.slice(2), `${file}: ${comment.slice(0, 60)}`).not.toContain('/*')
        expect(comment.endsWith('*/'), `${file}: ${comment.slice(0, 60)}`).toBe(true)
      }
    }
  })

  test('reading.css colour fallbacks follow dark mode through --markdown-* variables', () => {
    const css = readFileSync(join(root, 'app/assets/css/reading.css'), 'utf8')
    const colour = /var\(--ds-(text-[a-z-]+|border|bg-[a-z-]+|accent|status-[a-z-]+),\s*([^)]*)/g
    const reads = [...css.matchAll(colour)]
    expect(reads.length).toBeGreaterThan(0)
    for (const [read, , fallback] of reads) expect(fallback, read).toMatch(/^var\(--markdown-/)
  })

  test('has a shipped file for every `files` entry', () => {
    const present = new Set(readdirSync(root))
    for (const entry of pkg.files as string[]) {
      expect(present.has(entry.split('/')[0]!), entry).toBe(true)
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
  scan('src', (f) => f === 'index.ts')
  scan('src/testing', (f) => f.endsWith('.ts'))
  return files
}

describe('the stability tier', () => {
  test('every public file is tagged @experimental', () => {
    const files = publicFiles()
    expect(files.length).toBeGreaterThan(80)
    for (const file of files) {
      expect(readFileSync(join(root, file), 'utf8'), file).toContain('@experimental')
    }
  })

  test('the README says every export is experimental and lists no stable one', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    const section = readme.split('## Stability')[1]!.split('\n## ')[0]!
    expect(section).toContain('every public export is experimental')
    expect(section).not.toContain('The stable exports')
  })
})
