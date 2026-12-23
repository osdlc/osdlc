# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository: open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose
"Report a vulnerability".

Include the version, a short description, and steps to reproduce.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that
is the latest minor release.

## What to expect

This is a small project. We aim to reply within a week, tell you whether we
accept the report, and credit you in the release notes if you want that.

## What this library does that matters for security

- `check --regenerate` and `write`, and `regenerate` from code, run commands the repository names:
  `pnpm run build` for each TypeScript reference and the libraries it imports, and each family's
  `generator` from `families.json`. `write` and `regenerate` do not check that command first. Run
  them only on a repository you trust, as you would its build.
- Commands run with argument arrays and no shell. The exception is Windows, where a `.cmd` file such
  as pnpm's runs through `cmd.exe`, with each argument quoted for it.
- `check` alone runs no command. It reads the registry, the settings, the suites, the changesets,
  and the manifests and `tests/` of the libraries, and follows symlinks there. A problem it reports can
  quote what it read.
- The library writes no files itself. A build or a generator writes what it writes.
