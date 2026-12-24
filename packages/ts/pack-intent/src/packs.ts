import * as generated from './generated/packs.ts'
import type { Pack } from '@osdlc/pack-schema'

/**
 * The intent pack's declarations, as `pack.json` holds them.
 *
 * @experimental
 */
export const pack: Pack = generated.pack

/**
 * The intent pack and every pack it requires. It requires the document pack, so this is `[document, intent]`.
 *
 * @experimental
 */
export const packs: readonly Pack[] = generated.packs
