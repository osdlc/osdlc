# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository: open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose
"Report a vulnerability".

Include the version, a short description, and steps to reproduce. A minimal
code sample helps.

## Supported versions

Only the latest `0.x` release gets security fixes. The library is pre-1.0, so
older `0.x` releases are not patched. Upgrade to the latest release.

## What to expect

This is a small project. We aim to reply within a week. We will tell you
whether we accept the report and keep you updated until a fix is released.
We will credit you in the release notes if you want that.

## What this library does that matters for security

- It reads `osdlc/project.yaml`, `osdlc/.local/project.yaml` and
  `osdlc/portfolio.yaml` under the folder it is given, or the file
  `OSDLC_PROJECT_FILE` names. It runs nothing from them: a workflow's commands
  are returned as text, and the caller decides whether to run them. A caller
  that does should first check that it trusts the repository.
- Every path in a project file is refused unless it stays inside the project:
  no leading `/`, no `~`, no `..` and no backslash. The check is on the text. It
  does not follow a symlink, so a caller that opens a path from the file in a
  repository it does not trust should resolve it first, for example with
  `@osdlc/path-guard`.
- The personal file cannot change what the project is (`slug`, `description`,
  `links`, `data`), and the project file cannot name a path on a person's disk.
- `osdlc-config convert --write` writes `osdlc/project.yaml`, moves the records
  folder and appends to `.gitignore`, all under the folder it is given. The
  records folder is named by the old file, so it is checked like any path of a
  project file, and the move is refused when it is outside the repository or
  holds the old file. It refuses to overwrite a project file or a corpus
  folder that exists. Without
  `--write` it writes nothing.
