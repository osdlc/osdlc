/**
 * The host platforms `useDsOs` tells apart. Pure, so `chords.ts` and `@osdlc/ui/headless` read
 * the type without the composable, which imports Nuxt's `#imports`. Outside the layer, import it
 * from `@osdlc/ui/headless`.
 */
export type DsOs = 'mac' | 'windows' | 'linux'
