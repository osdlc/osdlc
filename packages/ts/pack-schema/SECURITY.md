# Security policy

## Reporting a vulnerability

Report a vulnerability in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description and the steps to reproduce. A small pack that shows the
problem helps.

## Trust

The package reads the YAML files of a pack and writes files. It does not run code from a pack.
Treat a pack that you do not trust with care:

- A pack's `pattern` values are regular expressions. The validator and the emitted schemas run them
  on your data. A pattern that backtracks without limit can make a check slow.
- `pack-schema build <dir>` writes under `<dir>/generated/`. It removes only
  `generated/schema/*.schema.json` files that it no longer emits and that carry the generated
  marker. It refuses a `generated/`, `generated/schema/` or file to write that is a symbolic link.
- `pack-schema corpus <dir> --out <folder>` writes into `<folder>`. It removes only files that
  have the generated marker and the name shape of a file it writes, or wrote before 0.2, and it does
  not follow symbolic links. It refuses a folder that is a symbolic link or holds one where it would write, a folder
  that holds the pack, and a folder that is not a profile.
- A required pack is found by Node resolution of `@osdlc/pack-<id>/pack.json`, or by the `--pack`
  map. Install only packs that you trust.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release. Upgrade to it.

## What to expect

This is a small project. We aim to reply within a week. We tell you if we accept the report, and we
keep you updated until a fix is released. We credit you in the release notes if you want that.
