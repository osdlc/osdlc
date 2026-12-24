---
"@osdlc/ui": minor
"@osdlc/app-frame": patch
---

Build `DsCommandPalette` and the palette contributions on [`@osdlc/command-palette`](https://www.npmjs.com/package/@osdlc/command-palette), a new dependency of `@osdlc/ui`. Props, slots, events and exports stay the same. What changes:

- Arrow keys skip disabled rows, and the first row that can be chosen is active. A disabled first row used to be active, and Enter did nothing.
- A row becomes active when the pointer moves over it, not when the list scrolls under a resting pointer.
- Pressing the mouse on a row or scope chip keeps focus in the field.
- Enter uses the rows as they are when it is pressed, also when they changed since the last render.
- Holding ⌫ to clear the query no longer resets the scope or removes the token.
- Arrows with a modifier held are left alone on the scope chips.
- A `scope` that names no chip becomes the first chip's key.
- Typing scrolls the new active row into view.
- A palette source that stops itself, such as on its own timeout, now counts as failed.
- `contributePaletteIn` and `contributeCommandPalette` do nothing while rendering on a server, where nothing would release the claim.
