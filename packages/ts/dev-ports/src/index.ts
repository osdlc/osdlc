/**
 * `@osdlc/dev-ports`: which port does this dev server bind?
 *
 * A port comes from `dev-ports.yaml` at the repository root, not from probing what happens to be
 * quiet. The table says which number is yours and which band owns it. The resolver gives you that
 * number, or the next free one in your own band when the same project is already running.
 */
export {
  bandOwning,
  candidatesFor,
  declaredPorts,
  findRegistryRoot,
  isUnsafePort,
  loadRegistry,
  parseRegistry,
  portFor,
  REGISTRY_FILE,
  registryProblems,
} from './registry.ts'
export type { Band, Entry, Registry } from './registry.ts'

export { isFree, leaseDir, resolveDevPort, resolveDevPorts } from './resolve.ts'
export type { Resolution, ResolveOptions } from './resolve.ts'
