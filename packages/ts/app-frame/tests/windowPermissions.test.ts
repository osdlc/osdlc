// @vitest-environment node
/**
 * Every call the layer makes to Tauri's window, webview and event API is
 * granted by `capabilities/shell-windows.json`.
 *
 * Tauri refuses an ungranted call only at runtime, and the frame catches and
 * logs the refusal, so a missing permission is silent in every other suite: a
 * detached view without `core:window:allow-close` docks back and stays open in
 * both windows.
 *
 * The calls are found with the TypeScript checker, so one made through
 * `getByLabel(id)?.close()` counts like a direct one. A call that `NEEDS` does
 * not list fails too: add it there with the permission Tauri's reference names,
 * and grant that permission in the capability. A method passed around without
 * being called is not seen.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * What each call needs, from https://v2.tauri.app/reference/acl/core-permissions/.
 * `WebviewWindow` has both `Window`'s and `Webview`'s methods, and where both
 * have one (`close`, `setFocus`) it runs `Window`'s.
 */
const NEEDS: Record<string, string[]> = {
  getCurrentWindow: [],
  getCurrentWebviewWindow: [],
  'new WebviewWindow': ['core:webview:allow-create-webview-window'],
  'WebviewWindow.getByLabel': ['core:window:allow-get-all-windows'],
  'WebviewWindow.close': ['core:window:allow-close'],
  'WebviewWindow.setFocus': ['core:window:allow-set-focus'],
  'WebviewWindow.listen': ['core:event:allow-listen'],
  'WebviewWindow.once': ['core:event:allow-listen'],
  'Window.close': ['core:window:allow-close'],
  'Window.setTitle': ['core:window:allow-set-title'],
  listen: ['core:event:allow-listen'],
  emit: ['core:event:allow-emit'],
  emitTo: ['core:event:allow-emit-to'],
  UnlistenFn: ['core:event:allow-unlisten'],
}

/** The permissions in `NEEDS` that `core:default` includes. */
const IN_CORE_DEFAULT = [
  'core:window:allow-get-all-windows',
  'core:event:allow-listen',
  'core:event:allow-unlisten',
  'core:event:allow-emit',
  'core:event:allow-emit-to',
]

/** The layer's sources by path. A Vue file's scripts are read as `<name>.vue.ts`. */
function layerSources(): Map<string, string> {
  const sources = new Map<string, string>()
  for (const dir of ['app', 'src']) {
    for (const name of readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })) {
      const path = join(ROOT, dir, name)
      if (name.endsWith('.ts')) sources.set(path, readFileSync(path, 'utf8'))
      if (!name.endsWith('.vue')) continue
      const { script, scriptSetup } = parse(readFileSync(path, 'utf8')).descriptor
      sources.set(`${path}.ts`, `${script?.content ?? ''}\n${scriptSetup?.content ?? ''}`)
    }
  }
  return sources
}

/** Each Tauri API call in `sources`, as a `NEEDS` key, with the files that make it. */
function tauriCalls(sources: Map<string, string>): Map<string, Set<string>> {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = (path) => sources.has(path) || fileExists(path)
  host.readFile = (path) => sources.get(path) ?? readFile(path)
  host.getSourceFile = (path, languageVersion, ...rest) => {
    const text = sources.get(path)
    return text === undefined
      ? getSourceFile(path, languageVersion, ...rest)
      : ts.createSourceFile(path, text, languageVersion, true)
  }
  const program = ts.createProgram([...sources.keys()], options, host)
  const checker = program.getTypeChecker()
  const calls = new Map<string, Set<string>>()

  function nameOf(node: ts.CallExpression | ts.NewExpression): string | undefined {
    const declaration = checker.getResolvedSignature(node)?.declaration
    if (!declaration?.getSourceFile().fileName.includes('/@tauri-apps/api/')) return undefined
    if (ts.isNewExpression(node)) {
      return `new ${checker.getTypeAtLocation(node).symbol.name}`
    }
    if (ts.isFunctionDeclaration(declaration)) return declaration.name?.text
    // The function `listen` resolves to, whatever the caller names it.
    if (ts.isTypeAliasDeclaration(declaration.parent)) return declaration.parent.name.text
    if (!ts.isPropertyAccessExpression(node.expression)) return node.expression.getText()
    // The receiver's type, not the class that declares the method: the checker
    // resolves `WebviewWindow.close` to `Webview`'s declaration.
    const receiver = checker.getTypeAtLocation(node.expression.expression)
    return `${checker.getNonNullableType(receiver).symbol.name}.${node.expression.name.text}`
  }

  for (const path of sources.keys()) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const name = nameOf(node)
        if (name !== undefined) {
          const files = calls.get(name) ?? new Set()
          calls.set(name, files.add(relative(ROOT, path).replace(/\.vue\.ts$/, '.vue')))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(program.getSourceFile(path)!)
  }
  return calls
}

describe('the shell-windows capability', () => {
  const calls = tauriCalls(layerSources())
  const { permissions } = JSON.parse(
    readFileSync(join(ROOT, 'capabilities/shell-windows.json'), 'utf8'),
  ) as { permissions: string[] }

  test('the scan finds the calls that dock, detach, raise and title a window', () => {
    // Without the API's types every call resolves to `any` and none is found.
    expect([...calls.keys()]).toEqual(
      expect.arrayContaining([
        'Window.close',
        'WebviewWindow.close',
        'new WebviewWindow',
        'WebviewWindow.setFocus',
        'Window.setTitle',
      ]),
    )
  })

  test('every Tauri API call the layer makes is listed in NEEDS', () => {
    const unlisted = [...calls].filter(([name]) => !Object.hasOwn(NEEDS, name))
    expect(unlisted.map(([name, files]) => `${name} in ${[...files].join(', ')}`)).toEqual([])
  })

  test('every Tauri API call the layer makes is granted', () => {
    const granted = new Set(permissions)
    if (granted.has('core:default')) for (const each of IN_CORE_DEFAULT) granted.add(each)
    const refused = [...calls].flatMap(([name, files]) =>
      (NEEDS[name] ?? [])
        .filter((permission) => !granted.has(permission))
        .map((permission) => `${name} in ${[...files].join(', ')} needs ${permission}`),
    )
    expect(refused).toEqual([])
  })
})
