# Security policy

## Reporting a vulnerability

Report a vulnerability in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description and the steps to reproduce.

## Trust

The package turns model data into plain objects. It reads no files and runs no code from your input.
The labels, paths and URLs in the objects come from the model as they are, so escape them where you
draw them. The shard client fetches only URLs under the base you give it, with `fetch` or the
function you pass.

`createModelHandler` answers with everything the query holds and checks no caller. Put your own
access check in front of it. It finds an element by `shardKey`, a 64-bit hash that is not
cryptographic, and does not detect two ids with one key. Do not serve a model whose ids an attacker
can choose.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release. Upgrade to it.

## What to expect

This is a small project. We aim to reply within a week. We tell you if we accept the report, and we
keep you updated until a fix is released. We credit you in the release notes if you want that.
