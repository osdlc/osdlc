import * as generated from './generated/index.ts'

export { pack, packs } from './packs.ts'

/**
 * The document pack, compiled. A consumer that only validates does not need it. Its shape is the
 * `Ir` of `@osdlc/pack-schema/ir`.
 *
 * @experimental
 */
export const ir: typeof generated.ir = generated.ir

/**
 * Checks a value of one of the pack's kinds and fills its defaults. Give it the kind name and the
 * node's envelope and props together, without `kind`.
 *
 * @experimental
 */
export const validate: typeof generated.validate = generated.validate
