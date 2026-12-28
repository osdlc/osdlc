---
"@osdlc/ui": minor
---

`DsPropertyEditor` fits an app that keeps no property types for the whole vault.

- Added: `typeScope="note"`. A picked type then shapes that value alone: `setType` is not emitted, `set` and `add` carry the kind, and no line mentions other notes. The default, `"vault"`, is as before.
- Added: `suggestions` complete a text value too, not only a list.
- Fixed: with an edit open on one row, Enter or Escape in another row's field no longer saves or cancels it.
