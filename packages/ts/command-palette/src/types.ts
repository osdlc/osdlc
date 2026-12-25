/** One row of a palette. A caller's own row type may carry any further fields. */
export interface PaletteItem {
  /** Unique across every group the palette shows. */
  key: string
  label: string
  /** Plain text at the end of the row. The local filter searches it too. */
  trailingText?: string | undefined
  /** Shown, but skipped by the arrow keys and never chosen. */
  disabled?: boolean | undefined
}

/** Rows under an optional heading. */
export interface PaletteGroup<T extends PaletteItem = PaletteItem> {
  label?: string | undefined
  items: readonly T[]
}

/** One chip of the scope row, such as "All" or "Commands". */
export interface PaletteScope<K extends string = string> {
  key: K
  label: string
  /** A character that selects this chip when typed into an empty field, such as `>`. */
  prefix?: string | undefined
}

/** The modifier keys held when a row was chosen. */
export interface PaletteModifiers {
  meta: boolean
  ctrl: boolean
  shift: boolean
  alt: boolean
}
