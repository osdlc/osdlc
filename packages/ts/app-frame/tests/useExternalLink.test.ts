import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { openExternalWithDeps, type ExternalLinkDeps } from '../app/composables/useExternalLink'

function makeDeps(overrides: Partial<ExternalLinkDeps> = {}) {
  const opened: string[] = []
  const windowed: string[] = []
  const deps: ExternalLinkDeps = {
    isTauri: true,
    openUrl: async (url) => {
      opened.push(url)
    },
    openWindow: (url) => {
      windowed.push(url)
      return true
    },
    ...overrides,
  }
  return { deps, opened, windowed }
}

let warnings: unknown[][] = []
let restore: { mockRestore: () => void } | null = null

beforeEach(() => {
  warnings = []
  restore = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args)
  }) as unknown as { mockRestore: () => void }
})

afterEach(() => {
  restore?.mockRestore()
})

describe('openExternalWithDeps', () => {
  test('a Tauri host opens through the opener plugin', async () => {
    const { deps, opened, windowed } = makeDeps()
    expect(await openExternalWithDeps('https://ollama.com/library/qwen3', deps)).toBe(true)
    expect(opened).toEqual(['https://ollama.com/library/qwen3'])
    expect(windowed).toEqual([])
    expect(warnings).toEqual([])
  })

  test('a browser host opens a window', async () => {
    const { deps, opened, windowed } = makeDeps({ isTauri: false })
    expect(await openExternalWithDeps('http://example.com', deps)).toBe(true)
    expect(windowed).toEqual(['http://example.com'])
    expect(opened).toEqual([])
    expect(warnings).toEqual([])
  })

  test('a blocked popup reports false and warns with the url', async () => {
    const { deps } = makeDeps({ isTauri: false, openWindow: () => false })
    expect(await openExternalWithDeps('https://example.com', deps)).toBe(false)
    expect(warnings).toEqual([[expect.stringContaining('external link'), 'https://example.com']])
  })

  test('a denied opener reports false and warns', async () => {
    const { deps } = makeDeps({
      openUrl: async () => {
        throw new Error('opener.open_url not allowed')
      },
    })
    expect(await openExternalWithDeps('https://example.com', deps)).toBe(false)
    expect(warnings).toHaveLength(1)
  })

  test('refuses non-http schemes without opening anything, warning each time', async () => {
    const { deps, opened, windowed } = makeDeps()
    const urls = ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c']
    for (const url of urls) {
      expect(await openExternalWithDeps(url, deps)).toBe(false)
    }
    expect(opened).toEqual([])
    expect(windowed).toEqual([])
    expect(warnings.map((args) => args[1])).toEqual(urls)
  })
})
