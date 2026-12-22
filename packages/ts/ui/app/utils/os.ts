/**
 * The host platforms `useDOs` tells apart. Pure, so `chords.ts` and `@determined/ui/headless` read
 * the type without the composable, which imports Nuxt's `#imports`. Outside the layer, import it
 * from `@determined/ui/headless`.
 */
export type DOs = 'mac' | 'windows' | 'linux'
