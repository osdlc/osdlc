import { describe, expect, test } from 'vitest'

import { SOURCE_EXT } from '../src/heuristic.ts'
import { LANGUAGES, languageNamed, languageOf } from '../src/index.ts'

describe('languageOf', () => {
  test.each([
    ['a.ts', 'TypeScript'],
    ['types.d.ts', 'TypeScript Typings'],
    ['UPPER.TS', 'TypeScript'],
    ['a.h', 'C Header'],
    ['a.json', 'JSON'],
    ['a.yml', 'YAML'],
    ['a.scss', 'Sass'],
    ['docker/Dockerfile', 'Dockerfile'],
    ['justfile', 'Just'],
    ['LICENSE-MIT', 'License'],
    ['.gitignore', 'gitignore'],
    ['x.constructor', undefined],
  ])('%s -> %s', (path, name) => {
    expect(languageOf(path)?.name).toBe(name)
  })

  test('a #! line names the language of an extensionless file', () => {
    expect(languageOf('bin/tool', '#!/usr/bin/env python3')?.name).toBe('Python')
    expect(languageOf('bin/tool', '#!/bin/bash')?.name).toBe('BASH')
    expect(languageOf('bin/tool', '#![allow(x)]')).toBeNull()
  })

  test('covers every extension the one-line heuristic treats as source', () => {
    for (const ext of SOURCE_EXT) expect(languageOf(`x${ext}`), ext).not.toBeNull()
  })

  test('the overlay is applied', () => {
    expect(languageNamed('CSS')?.lineComment).toEqual([])
    expect(languageNamed('JSON')?.type).toBe('data')
    expect(languageNamed('Markdown')?.type).toBe('prose')
    expect(languageNamed('Rust')?.docLine).toEqual(['///', '//!'])
    expect(languageNamed('Vue')?.quotes.map((q) => q.start)).toContain("'")
    expect(LANGUAGES.length).toBeGreaterThan(370)
    expect(new Set(LANGUAGES.map((l) => l.id)).size).toBe(LANGUAGES.length)
  })
})
