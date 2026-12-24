---
"@osdlc/cli-tool": patch
"@osdlc/wayfinder": patch
---

Fixed: four answers of the shared `trust` and `config` commands, which `way` uses too.

- `trust` names the scope of a one-tool grant in its text, `trusted /repo (moon)`, for a grant and `--show`, and in the messages of `--untrust`. A grant used to print the line of a whole-repository grant. `--untrust --scope` in a repository trusted as a whole says that the whole repository is trusted; it used to say that there was no marker. The JSON is unchanged.
- `trust --show` names the policy rule that matched: `trusted /work/app (by path '/work/**')`.
- `config explain` of an object, such as a key above settings, gives the merged value that `config get` gives. Each layer it was merged from has `won: true` and is in `source`, as `default,user`. It used to give the highest layer's part alone.
- `way config unset` removes an unknown key that the file has, so a typo or a setting from an older version no longer needs an edit by hand. An unknown key that is not in the file is still a usage error.
