# Working in osdlc/osdlc

@AGENTS.md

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
