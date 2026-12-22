// `@determined/ui/headless` is reachable without Nuxt: `src/index.ts`, and everything it reaches,
// type-checks with plain `tsc` under the package's own `tsconfig.json`, which knows no `#imports`.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('@determined/ui/headless', () => {
  test('type-checks with plain tsc, outside Nuxt', () => {
    const config = ts.readConfigFile(join(packageDir, 'tsconfig.json'), ts.sys.readFile)
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, packageDir)
    const program = ts.createProgram([join(packageDir, 'src/index.ts')], {
      ...parsed.options,
      noEmit: true,
    })
    const diagnostics = ts.getPreEmitDiagnostics(program).map((d) =>
      ts.formatDiagnostic(d, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => packageDir,
        getNewLine: () => '\n',
      }),
    )
    expect(diagnostics).toEqual([])
  }, 60_000)
})
