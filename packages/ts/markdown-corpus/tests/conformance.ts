/**
 * The runner of the markdown-corpus conformance suite,
 * `packages/conformance/markdown-corpus/suite.json`. The test and the
 * generator share it.
 *
 * Every case gives the files of a small corpus. The sections ask one question
 * of it:
 *
 * - `paths`: which files the model lists, ascending.
 * - `resolve`: what `target` resolves to when written in the note `from`.
 * - `backlinks`: which notes link to the note `note`, ascending.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { createLinkResolver, scanVault } from '../src/index.ts'

export const SUITE_PATH = join(
  import.meta.dirname,
  '../../../conformance/markdown-corpus/suite.json',
)

export const SECTIONS = ['paths', 'resolve', 'backlinks'] as const
export const CASE_KEYS = ['name', 'input', 'expect', 'skip']
export const INPUT_KEYS = ['files', 'from', 'target', 'note']

export interface Input {
  /** Corpus-relative path to file text. */
  files: Record<string, string>
  from?: string
  target?: string
  note?: string
}

export interface Case {
  name: string
  input: Input
  expect: Record<string, unknown>
  skip?: Record<string, string>
}

export interface Suite {
  family: string
  reference: string
  referenceVersion: string
  sections: Record<string, { description: string; cases: Case[] }>
}

export function readSuite(): Suite {
  return JSON.parse(readFileSync(SUITE_PATH, 'utf8')) as Suite
}

/** The unknown keys of a case or an input, as messages. */
export function checkInput(name: string, c: Record<string, unknown>): string[] {
  const input = c['input'] as Record<string, unknown> | undefined
  return [
    ...Object.keys(c)
      .filter((k) => !CASE_KEYS.includes(k))
      .map((k) => `${name}: unknown case key ${k}`),
    ...Object.keys(input ?? {})
      .filter((k) => !INPUT_KEYS.includes(k))
      .map((k) => `${name}: unknown input key ${k}`),
  ]
}

/** What this package gives for `input` in `section`. */
export async function run(section: string, input: Input): Promise<Record<string, unknown>> {
  const root = mkdtempSync(join(tmpdir(), 'markdown-corpus-conformance-'))
  try {
    for (const [path, text] of Object.entries(input.files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    const index = await scanVault(root)
    switch (section) {
      case 'paths':
        return { paths: index.notes.map((n) => n.file.path).sort() }
      case 'resolve': {
        const from = index.byPath.get(input.from ?? '')
        return { path: createLinkResolver(index)(input.target ?? '', from)?.file.path ?? null }
      }
      case 'backlinks':
        return { backlinks: [...(index.byPath.get(input.note ?? '')?.backlinks ?? [])].sort() }
      default:
        throw new Error(`unknown section ${section}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
