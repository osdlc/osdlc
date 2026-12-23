// Stand-in for Nuxt's `#imports` in vitest, which has no Nuxt build. Suites install `useState` and
// `useColorMode` as globals; each export looks its global up per call, so a suite may swap a stub
// after load.
const globals = globalThis as Record<string, unknown>

function callGlobal(name: string, args: unknown[]): unknown {
  const stub = globals[name]
  if (typeof stub !== 'function') {
    throw new TypeError(
      `#imports stand-in: the global \`${name}\` is ${typeof stub}, not a function`,
    )
  }
  return Reflect.apply(stub, globals, args)
}

export const useState = (...args: unknown[]) => callGlobal('useState', args)
export const useColorMode = (...args: unknown[]) => callGlobal('useColorMode', args)
