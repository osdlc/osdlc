// The package shape and the stability tier. The shape is the Nuxt layer shape: source ships, `main`
// is the layer config and there is no `exports` map. Every public file and every exported name in
// a `.ts` file carries `@experimental`, and the README says so.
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

const EXPORT = /^export\s+(declare\s+)?(async\s+)?(function|const|let|interface|type|class|enum)\b/

describe('the stability tier', () => {
  test('every public file is tagged @experimental', () => {
    const files = publicFiles()
    expect(files.length).toBeGreaterThan(100)
    for (const file of files) {
      expect(readFileSync(join(root, file), 'utf8'), file).toContain('@experimental')
    }
  })

  test('every exported name in a source file has @experimental in its doc comment', () => {
    for (const file of publicFiles()) {
      const lines = readFileSync(join(root, file), 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (!EXPORT.test(line)) return
        let start = index - 1
        while (start >= 0 && !lines[start]!.includes('/**')) {
          if (!lines[start]!.trim().startsWith('*') && !lines[start]!.includes('*/')) break
          start -= 1
        }
        const doc = start >= 0 ? lines.slice(start, index).join('\n') : ''
        expect(doc, `${file}:${index + 1} ${line}`).toContain('@experimental')
      })
    }
  })

  test('the README says every export is experimental and lists no stable one', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    const section = readme.split('## Stability')[1]!.split('\n## ')[0]!
    expect(section).toContain('every public export is experimental')
    expect(section).not.toContain('The stable exports')
  })
})
