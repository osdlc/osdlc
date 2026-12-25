# osdlc (Open SDLC)

This repository holds the `@osdlc` libraries, under `packages/`.

## Plugins

The osdlc plugins for Claude Code, Codex, Cursor and Pi are in
[osdlc/marketplace](https://github.com/osdlc/marketplace): `sdlc`, `craft`, `parley` and
`skillwright`. Its README has the install steps for each agent. In Claude Code:

```text
/plugin marketplace add osdlc/marketplace
/plugin install sdlc@osdlc
```

This repository used to be a marketplace too, with the same name. If you added it, replace it and
install your plugins again:

```text
/plugin marketplace remove osdlc
/plugin marketplace add osdlc/marketplace
/plugin install sdlc@osdlc
/plugin install craft@osdlc
```

The tags `v<version>` here mark earlier sdlc releases. Newer ones are in osdlc/marketplace, with
the changelog.

## Libraries

`packages/` holds the libraries developed in this repository and published to npm from it. See
[packages/README.md](./packages/README.md) for the list and for how they are developed and
released.

## License

Apache-2.0 with an AI-training restriction (see [LICENSE](./LICENSE)). Because of the added
condition this is source-available, not OSI-approved open source. See also [NOTICE](./NOTICE).
