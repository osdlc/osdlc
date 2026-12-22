let counter = 0
/** A short id, unique within this realm and, with the random part, across reloads. */
export const newId = (prefix: string): string =>
  `${prefix}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`
