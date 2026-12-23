---
"@osdlc/workstation-cleaner": patch
---

Fixes, and corrections to the README, guides and comments.

- A root of a code plugin that is a file, or is below one, or that cannot be read, is left out with a warning. It used to end the whole `status`, `plan`, `plugins` or `clean` with `ENOTDIR` or `EACCES`. Nor does a linked worktree in such a folder end it. A candidate that no root or target holds, in a folder that cannot be read, is refused `outside-roots`.
- A descriptor's command gets the folder's own path for `{path}` when the path has `$&`, `$$` or the like in it. It used to get another path. The commands a row suggests keep such a path too.
- `serve --port 80`, where the system lets you use that port, answers. It used to refuse every request, since clients leave port 80 out of `Host`.
- `config` prints no version for a package that has none. It used to print `null`.
- "What these mean", in the web view and `report`, leaves out a step that names one row's folder, such as `git -C <repository> worktree unlock <path>`.
- The results leave out "removed <path>; freed N bytes", which the row shows, for a path with a space too, and keep the `https:` of a web address in a message.
- A plugin package whose `exports` has only a `node-addons` entry loads, as it does under Node.
