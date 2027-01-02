# @osdlc/dev-ports

One table of development ports for a repository, and a resolver that turns a name in it into a port
you can bind now.

Every dev server, Storybook and test server gets a number of its own, written down in one file. You
get that number almost every time. When the same project is already running, in another worktree or
another terminal, you get the next free number near it. A lease keeps two launches at the same moment
from getting the same one.

Use it when several projects or worktrees run side by side and their ports collide. For one app that
only needs any free port, [get-port](https://github.com/sindresorhus/get-port) is enough.

## Install

```sh
npm install --save-dev @osdlc/dev-ports
```

The package is ESM only and needs Node.js 22 or later.

## The table

Put `dev-ports.yaml` at the root of the repository:

```yaml
bands:
  apps:
    range: [14000, 14099]
    owner: apps
  packages:
    range: [14100, 14199]
    owner: packages

reserved:
  14050:
    why: The payment simulator always listens here.

ports:
  web:
    port: 14000
    band: apps
    project: apps/web
  docs:
    port: 14100
    band: packages
    project: packages/docs
```

- A **band** is a range of ports with one owner, a path in the repository.
- A **port** has a name, a number inside its band, and the project it is for.
- A **reserved** number is one that something else needs, so it is never handed out. A plain list,
  `reserved: [14050]`, works too.

`dev-ports check` reports a port declared twice, reserved or outside its band, bands that overlap, and ports
that browsers refuse to load. Run it before each commit.

## From a script

```sh
dev-ports run web -- sh -c 'exec vite --port "$DEV_PORT_WEB"'
```

`run` picks the port, puts it in the command's environment as `DEV_PORT_<NAME>`, and holds it until
the command exits. For a name that is a valid shell variable it sets `<name>` too.

| Command | What it does |
| --- | --- |
| `dev-ports run <name>... -- <cmd>` | Runs a command with its ports in the environment |
| `dev-ports get <name>...` | Prints the declared port |
| `dev-ports resolve <name>...` | Prints `NAME=PORT` for a port that is free now, and holds nothing |
| `dev-ports tauri --app <name> [args]` | Runs the app's Tauri CLI; see below |
| `dev-ports list [band]` | Prints the table |
| `dev-ports free <band>` | Prints numbers nobody has taken yet |
| `dev-ports check` | Reports what is wrong with the table, and exits 1 |

To choose a port by hand, set `DEV_PORT_<NAME>`, in capitals with `_` for `-`:
`DEV_PORT_WEB=15000 dev-ports run web -- …`. It is used as it is, with no check.

## From code

```ts
import { resolveDevPort } from '@osdlc/dev-ports'

const { port, release } = await resolveDevPort('web')
// Listen on `port`, and call this when you stop:
release()
```

`resolveDevPorts` takes several names and gives you all of them or none. A `DEV_PORT_<NAME>` is
ignored here unless you pass `honourOverrides: true`.

## Tauri

Tauri and the frontend dev server must agree on a port. Set this as the app's `tauri` script:

```json
"tauri": "dev-ports tauri --app notes"
```

For `dev`, `ios dev` and `android dev` it resolves `notes` and passes Tauri the matching `devUrl`. The
frontend reads its port from `TAURI_DEV_PORT`. Entries called `notes-storybook`, `notes-mcp` and
`notes-http`, where the table has them, become `STORYBOOK_PORT`, `MCP_PORT` and `HTTP_PORT`. Every
other Tauri command passes through unchanged.

## Choosing bands

Keep bands between 14000 and 31999. Browsers refuse a list of lower ports, such as 5060, 6000 and
6667, and a dev server on one of them starts but does not load. From 32768 up, the operating system
hands ports to outgoing connections.

Leave room in a band: a second copy of a project gets a port from the same band, never from another
owner's.

[How a port is picked](./docs/guide/how-a-port-is-picked.md) covers the order, the leases, signals and
exit codes.

## Exports

Every export is experimental and may change in any 0.x release.

| Export | What it is |
| --- | --- |
| `resolveDevPort`, `resolveDevPorts` | A bindable port for a name, or for several, each with `release` and `addHolder` |
| `isFree(port)` | Whether nothing listens on a port |
| `leaseDir()` | Where the leases are |
| `loadRegistry(start?)`, `findRegistryRoot(start)`, `REGISTRY_FILE` | Find and read the table above a directory |
| `parseRegistry(yaml)`, `registryProblems(registry)` | Read a table from text, and list what is wrong with it |
| `portFor`, `candidatesFor`, `declaredPorts`, `bandOwning`, `isUnsafePort` | Questions about a table |

The types are `Registry`, `Band`, `Entry`, `Resolution` and `ResolveOptions`.

## Running from a checkout

`dev-ports dev link <checkout>` makes the installed command run a checkout of this package, and
`dev-ports dev off` undoes it. See
[`@osdlc/cli-tool`](https://github.com/osdlc/osdlc/tree/main/packages/ts/cli-tool#running-from-a-checkout).

## Licence

Licensed under `MIT OR Apache-2.0`, at your option: see [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
