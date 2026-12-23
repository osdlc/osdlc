---
"@osdlc/ui": minor
---

Fixes across the components, themes and composables, and corrections to the guides and comments.

New, all optional: `DsDateTimeInput` emits `unreadable` and takes `describedby` and `invalid`. `DsTagInput` takes `label`, `describedby` and `invalid`.

**Forms and properties**

- `DsSchemaForm`: with the draft in a plain `ref()`, folds, variant memory and focus stay with their row when a list or map changes. Text with line breaks is edited in a textarea and keeps them. A map name that was refused stays held until it is written or reverted. The chip of a property whose schema is `true` adds it.
- `DsPropertyEditor`: Save leaves text, numbers, lists and dates nobody changed as they were. It used to flatten a mapping or multi-line text under a "Text" type, empty a date and time it could not read, cut a date to 10 characters and turn lists of numbers into text. A time it cannot read is no longer dropped on Enter. A value typed in the add row survives a change of type. Focus returns to the button that opened an edit. Nothing is saved once the editor is read only.
- `DsTagInput` handles duplicate tags, and `normalize="lowercase"` compares without case.
- `DsNumberStepper`: a step always moves the value, such as metres shown in feet, and a step after unreadable text emits `unreadable: false`.

**Dates and times**

- `parseWhen` and the date and time fields read a time that a clock change repeats as the first one, in every zone, and move a skipped time forward. East and west of UTC used to differ. An offset too large for a date, and a year before 100, are unreadable instead of an error or a wrong date.

**Dialogs, toasts and palette**

- A toast can be pressed and read while a dialog is open, and a press on it leaves the dialog open.
- `DsConfirmDialog`: the "Hide this message" tick no longer carries over to a question that replaces the open one.
- `DsConflictDialog` opens above other dialogs, and Android's back closes it first. One Escape no longer closes two dialogs where the browser has a close watcher.
- A `DsDialogBlur` with `anchor="top"` fits the screen.
- `DsFileSaveBanners` moves focus also when the host removes the banner later.
- `DsCommandPalette` and `DsQuickPick`: rows are out of the tab order, an Escape that cancels an IME composition closes nothing, and arrowing keeps the active row in view. The palette has an accessible name, and Enter works when it is mounted open. A disabled `DsQuickPick` cannot be clicked.

**Grid, tabs and tables**

- `DsDataGrid` is no longer blank after a reload or a filter while scrolled. IME composition works in its editors. An open edit closes when its row changes other than by the grid's own edits, since the row may then hold another record. When an edit moves its row at once, focus follows the cell. Rows without a group no longer sit under the group before them. Very small numbers do not read as 0.
- `DsTabStrip` keeps focus when a tab is closed from the keyboard, has a tab stop when no tab is active, and does not move a pinned tab.
- `DsTable` without `columns` shows the columns of its data.
- `DsPathChange` marks only the deleted file or folder, not its parent.

**Themes and appearance**

- `useAppearance` reads saved choices and the product's defaults in a server-rendered app. They were ignored, and the first change overwrote the saved ones.
- A subtree with `data-theme="default"` shows the default theme's colours inside another theme.
- `set()` and the `icons` ref refuse an unavailable icon rendering, as `setIcons()` does.
- The fallback colours of `useVizPalette` match the default theme.

**Chords, formats and the codemod**

- On macOS, chords with `alt` and a letter, digit or symbol match. `mod++` names the plus key (`mod+shift++` where typing `+` needs Shift), and Delete, Home, End and the page keys have proper hints.
- `formatBytes` of less than one byte is in bytes.
- `migrate-ds.mjs` runs from a pnpm install, where it did nothing, and leaves class names such as `d-flex` alone. On Windows, the old `D` component names are registered.

Also fixed: smaller cases of duplicate keys, names such as `constructor`, focus, and labels for assistive technology.
