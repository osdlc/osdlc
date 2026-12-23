import * as generated from './generated/packs.ts'
import type { Pack } from '@osdlc/pack-schema'

/**
 * The sdlc pack's declarations, as `pack.json` holds them.
 *
 * @experimental
 */
export const pack: Pack = generated.pack

/**
 * The sdlc pack and every pack it requires. Each pack's requirements come first, so this is `[document, document, intent, sdlc]`:
 * intent requires document too, and the compiler accepts the repeat.
 *
 * @experimental
 */
export const packs: readonly Pack[] = generated.packs
