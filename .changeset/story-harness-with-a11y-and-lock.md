---
"@osdlc/story-harness": minor
---

`story-shots --with-a11y` runs the accessibility check in the same visit as the screenshot check or `--update`: each story is opened once, shot, then scanned, in place of a second run with `--a11y`. The scan and `test-results/story-a11y/a11y-report.json` are the same as under `--a11y`. To move to it, add the flag to the check script, drop the separate `--a11y` run, and add `test-results/story-a11y/` to the outputs of a cached check task.

`story-shots` now runs once at a time per machine, in every mode: a second run prints which run it waits for, then starts when that one ends. Drop any lock you wrapped around the command. `STORY_SHOTS_LOCK` names another lock file, and `STORY_SHOTS_LOCK=off` takes no lock.

An interrupted `story-shots` now stops its container, which used to run on to the end.

No shot changes.
