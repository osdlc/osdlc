# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository: open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose
"Report a vulnerability".

Include the version, a short description, and steps to reproduce. A minimal
code sample helps.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that
is the latest minor release. Upgrade to it.

## What to expect

This is a small project. We aim to reply within a week. We will tell you
whether we accept the report and keep you updated until a fix is released.
We will credit you in the release notes if you want that.

## Scope

This package edits markdown in the browser. HTML blocks render through the
sanitize allowlist of `@osdlc/markdown-render`, and no raw document text reaches
`innerHTML`. Link and embed URLs come from the host's resolver, and the editor
never fetches them. Report sanitizing and parsing issues in the renderer the
same way; the sanitize schema is in `@osdlc/markdown-render`.
