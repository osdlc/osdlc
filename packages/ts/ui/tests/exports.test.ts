// The package shape and the stability list. The shape is the Nuxt layer shape: source ships, `main`
// is the layer config and there is no `exports` map. The list in the README names the experimental
// files, and the `@experimental` tags in the source must agree with it.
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

  test('has a shipped file for every `files` entry', () => {
    const present = new Set(readdirSync(root))
    for (const entry of pkg.files as string[]) {
      expect(present.has(entry.split('/')[0]!), entry).toBe(true)
    }
  })
})

/** The files whose header comment carries `@experimental`, by the name the README uses. */
function taggedExperimental(): string[] {
  const found: string[] = []
  const scan = (dir: string, ext: string) => {
    for (const file of readdirSync(join(root, dir)).filter((f) => f.endsWith(ext))) {
      const head = readFileSync(join(root, dir, file), 'utf8')
        .split('\n')
        .slice(0, 60)
        .join('\n')
      if (head.includes('@experimental')) found.push(file.slice(0, -ext.length))
    }
  }
  scan('app/components', '.vue')
  scan('app/composables', '.ts')
  scan('app/utils', '.ts')
  return found.sort()
}

describe('the stability list', () => {
  test('the README lists exactly the files tagged @experimental', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    const section = readme.split('The experimental exports of `@osdlc/ui`:')[1]!.split('\n\n')[1]!
    const listed = [...section.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]!).sort()
    expect(listed).toEqual(taggedExperimental())
  })
})
