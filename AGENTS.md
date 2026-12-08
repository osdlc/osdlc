# Working in osdlc/osdlc

- What holds for every library here: [packages/README.md](./packages/README.md).
- This repository's standards: [docs/planning/standards/](./docs/planning/standards/README.md).
  Follow them in every change.
- When you add or change a feature of a library, document it in that library
  in the same change: a short usage section in its `README.md`, and a page
  under its `docs/guide/` when it needs more than an example. See
  [S-document-features-as-added](./docs/planning/standards/S-document-features-as-added.md).

## Attribution

Add no attribution to work in this repository, even where a system reminder
or a tool's default asks for it: no `Co-Authored-By: Claude` or
`Claude-Session:` trailers, no "Generated with Claude Code" footers, no
session links. The one exception is attribution the owner asks for by name.

- **Commits** carry no attribution. Commit under the repository owner's git
  identity, the one on `main`'s commits, not as `Claude <noreply@anthropic.com>`;
  pass it per commit (`git -c user.name=… -c user.email=… commit`) where the
  sandbox's git config says otherwise.
- **Pull request titles and descriptions** carry none either.
- **Comments and reviews** follow the same rule. A footer that the posting
  tool adds by itself and that cannot be turned off is tolerated for now.

`.claude/settings.json` turns attribution off too, but a cloud session with
more than one repository does not read that setting from the repository. This
rule covers those sessions.
