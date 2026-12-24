# Security policy

## Reporting a vulnerability

Report a vulnerability in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description and the steps to reproduce.

## Trust

The package draws the model data that you give it. It reads no files. The components fetch nothing
themselves: `EntityDetails` and `EntityOverview` ask the client you pass, and `<system-model-graph>`
fetches from the URL in its `data` attribute. Give them a client and a URL that you trust.

`treemapSvg` escapes the names, paths and ids that it writes into the SVG. It puts
`TreemapSvgOptions.style` in as it is, so pass only CSS of your own.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release. Upgrade to it.

## What to expect

This is a small project. We aim to reply within a week. We tell you if we accept the report, and we
keep you updated until a fix is released. We credit you in the release notes if you want that.
