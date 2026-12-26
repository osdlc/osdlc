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

## Large and hostile patterns

Apart from `contains`, the engine has no size limit in this version. Cost grows faster than
linearly with pattern size. Measured on Bun 1.4.2:

- `*a` repeated 2,048 times against `*b` repeated 2,048 times took 15.8 s and
  3.1 GB.

Patterns of a few segments finish in a few milliseconds.

Brace nesting is limited. A pattern with `{` groups nested more than 64 deep
throws an `IntersectError` with code `PATTERN_TOO_DEEP`, so a hostile pattern
cannot overflow the stack. This limit does not bound time or memory. The
cost above still applies.

`contains` can take time that grows exponentially with a pattern, so it does
have a limit. When one inner pattern takes more than 5,000,000 steps, it throws
an `IntersectError` with code `PATTERN_TOO_COMPLEX`. Patterns that reach the
limit take about a second on Node 22. The limit is for each inner pattern, so
cap their number too.

`./fs` lists the whole tree under `cwd` before it filters, and does not follow
symbolic links. Do not pass an untrusted `cwd`, and do not point it at a very
large tree.

If you pass patterns from untrusted input, cap them first. For example, allow
at most 256 characters and 32 segments per pattern.

## What to expect

This is a small project. We aim to reply within a week. We will tell you
whether we accept the report and keep you updated until a fix is released.
We will credit you in the release notes if you want that.
