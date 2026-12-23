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

## Web access

`WebAccessSettings`, `ShareLinkList` and `app/utils/web-access.ts` let a person share the app over the network. They issue share links and QR codes, and they can grant an `admin` role and a `terminal` permission. These parts are experimental and have had no security review. Report a problem in them as you would any other vulnerability. Do not enable web access on an untrusted network. The host's own checklist is in the [README Security section](./README.md#security).
