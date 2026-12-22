import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// `./core` imports no Vue. Read every source file's import specifiers
// (not its comments) and refuse a framework package.
const dir = join(import.meta.dirname, '../src/core')
const FORBIDDEN = /^(vue|vue-router|@vue\/.*|pinia)$/

function specifiers(source: string): string[] {
  return [
    ...source.matchAll(
      /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g,
    ),
  ].map((m) => (m[1] ?? m[2] ?? m[3])!)
}

describe('@osdlc/terminal-vue/core', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'))

  it('has source files to check', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  for (const file of files) {
    it(`${file} imports no Vue`, () => {
      const bad = specifiers(readFileSync(join(dir, file), 'utf8')).filter((s) => FORBIDDEN.test(s))
      expect(bad).toEqual([])
    })
  }

  it('the specifier scan sees a Vue import', () => {
    expect(specifiers(`import { ref } from 'vue'\nexport * from './x.ts'`)).toEqual([
      'vue',
      './x.ts',
    ])
  })
})
