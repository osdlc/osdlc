# Security policy

## Reporting a vulnerability

Report vulnerabilities in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description, and the steps to reproduce.

## What the scanner reads

`scanVault` reads files from the folder you give it. Use it only on folders you trust.

- It follows a symbolic link to a file or a folder. The link can point outside the scanned folder.
  The scanner skips a link that loops back into a folder it is already walking, and a broken link.
- It reads each markdown file whole. It sets no limit on file size or on the number of files.
- It returns the file names, sizes, times and text-derived fields of what it finds. A note can
  show data from a file outside the folder, through a link.

A later release may add an option to refuse links that leave the folder. Until then, copy the
notes to a folder you control if you do not trust the source.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release.

## What to expect

This is a small project. We aim to reply within a week. We tell you whether we accept the report.
We credit you in the release notes if you want that.
