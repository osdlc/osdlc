import * as generated from './generated/packs.ts'
import type { Pack } from '@osdlc/pack-schema'

/**
 * The document pack's declarations, as `pack.json` holds them.
 *
 * @experimental
 */
export const pack: Pack = generated.pack

/**
 * The document pack and every pack it requires. It requires none, so this is `[pack]`.
 *
 * @experimental
 */
export const packs: readonly Pack[] = generated.packs
