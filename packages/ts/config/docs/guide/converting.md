# Converting an older `sdlc.yaml`

Nothing reads the older `sdlc/sdlc.yaml` or any of its keys. A repository that
has one is converted once, and after that only `osdlc/project.yaml` counts.

## See what would happen

```sh
npx osdlc-config convert
```

This writes nothing. It prints:

- the new `osdlc/project.yaml`;
- the records folder it would move to `osdlc/corpus`;
- the lines it would add to `.gitignore`;
- every setting the new file does not hold, with the tool or place that owns
  it now.

What is kept: `slug`, `workflows`, `profiles`, the tracker (`tracker.kind`
becomes `tools.tracker`) and a code host override (`code_host.override`
becomes `tools.code-host`). The records folder, `entities` in the old file,
becomes `data.corpus.path`, and is always `osdlc/corpus` afterwards.

What is not kept falls into four groups:

| Group       | Examples                                 | Where it goes                                       |
| ----------- | ---------------------------------------- | --------------------------------------------------- |
| Tool        | `pr_update`, `customs`, `router`, `mcp`  | The tool's own settings                             |
| Workflow    | `hooks`, `schedules`, `chain`            | A workflow setting. Version 1 of the spec has none  |
| Workstation | `notify`, `host`, `usage`, `checkout`    | One person's machine, under `~/.config/osdlc/`      |
| Dropped     | `knowledge`, `issues`                    | Nowhere. Nothing read it                            |

A key the converter does not know is listed as `unknown`, for you to place.

## Apply it

```sh
npx osdlc-config convert --write
npx osdlc-config check
```

`--write` refuses when `osdlc/project.yaml` or `osdlc/corpus` already exists,
when the records folder the old file names is outside the repository or holds
the old file, and when the result would not be a valid project file. It says why and writes
nothing.

It leaves `sdlc/sdlc.yaml` in place. The settings it did not carry still live
only there, so delete the file when each has moved to its owner.

Moving the records folder changes every path that pointed into it. Search the
repository for the old path (`sdlc/entities` by default) and fix the links,
scripts and CI steps that use it, in the same pull request.

## From code

```ts
import { applyConversion, planConversion } from '@osdlc/config'

const plan = planConversion(root)
if (plan.blockers.length === 0) applyConversion(plan)
for (const setting of plan.notCarried) {
  console.log(`${setting.key}: ${setting.owner} (${setting.home})`)
}
```

`convertLegacy(old)` does the same for a parsed file and touches no disk.
