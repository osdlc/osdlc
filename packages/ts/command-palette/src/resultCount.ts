/** How long a changed count waits before it is announced, so typing does not read out every keystroke. */
export const RESULT_COUNT_DELAY_MS = 400

/** The result count as a screen reader hears it: "No matches", "1 result", "5 results". */
export function resultCountText(count: number): string {
  if (count === 0) return 'No matches'
  return `${count} ${count === 1 ? 'result' : 'results'}`
}
