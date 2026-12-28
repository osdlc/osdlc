# @osdlc/dev-ports

## [0.1.0] - 2026-12-28

First release. It was the private package `@kioac/dev-ports`; what differs from its last version:

- The command and the library run on Node.js, with no need for Bun.
- `dev-ports tauri --app <name>` replaces `tauri-wrapper.mjs`. It looks for the table above the
  app's directory, and releases its leases when Tauri exits.
- The table may have inline comments. A port, range or reserved number that is not a number is
  reported by `registryProblems` and `dev-ports check`.
- `parseServe` and the `Serve` type are gone. Other sections of the file are ignored.
- `reserved` may be a plain list. A port that is both declared and reserved is reported.
- `resolve` leaves no lease file behind.
- A lease records when its process started, so a later process with the same id does not hold it.
- On Linux the leases are in one place whatever the session: `~/.local/share/run/dev-ports`, no longer
  under `XDG_RUNTIME_DIR`.
- `isUnsafePort` is exported.
- The `@kioac/dev-ports/registry` entry is gone; import from the package.
