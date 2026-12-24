/**
 * Design tokens for web and terminal tools, and the helpers that apply them.
 *
 * - Tokens as data: {@link colors} for each theme, {@link radii} and
 *   {@link fonts}.
 * - Web: {@link cssSheet} and {@link tokensCss}, a sheet of CSS custom
 *   properties for light and dark.
 * - Terminal: {@link detectColorLevel} decides whether a stream gets color,
 *   and {@link ansiColors} gives each token's escape sequences at that level.
 * - Untrusted text: {@link stripControls} removes terminal controls,
 *   {@link stripEach} does so for each value put into a template,
 *   {@link controlPattern} matches the same control characters one at a
 *   time, {@link reveal} and {@link revealLine} show hidden characters as
 *   escapes, and {@link fitWidth} cuts a line to a number of columns.
 *
 * Errors are `RangeError`s for an argument out of range, with messages that
 * start with `ux:`. A color string that `@osdlc/color` cannot parse throws
 * its `Error`.
 */

export {
  COLOR_TOKENS,
  CONTRAST_PAIRS,
  THEMES,
  ansi16,
  colors,
  fonts,
  radii,
  type ColorToken,
  type Palette,
  type Theme,
} from './tokens.ts'
export { cssSheet, tokensCss, type CssSheetOptions } from './css.ts'
export { COLOR_LEVELS, detectColorLevel, type ColorDetectInput, type ColorLevel } from './detect.ts'
export {
  ANSI16_PALETTE,
  ANSI256_PALETTE,
  ANSI_BG_RESET,
  ANSI_FG_RESET,
  ansiCodes,
  ansiColors,
  nearestAnsi16,
  nearestAnsi256,
  paint,
  type AnsiCodes,
} from './ansi.ts'
export {
  controlPattern,
  displayWidth,
  fitWidth,
  reveal,
  revealLine,
  stripControls,
  stripEach,
  type FitWidthOptions,
  type StripControlsOptions,
  type StripEachTag,
} from './text.ts'
