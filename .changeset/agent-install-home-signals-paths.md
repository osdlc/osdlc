---
"@osdlc/agent-install": patch
---

Fixed: installing claude under a `home` other than the user's, stopping on a signal, relative folders, and the error of a program that did not exit by itself.

- claude is installed under `home`. Its installer read the user's `HOME` whatever `home` said, so the last step found no CLI under `home`, or an older one. The plan's step is now `env HOME=<home> bash <script> <version>`, and a `runner` factory is asked for `env` where it was asked for `bash`.
- SIGINT, SIGTERM or SIGHUP sent to the `agent-install` command stops the program it is running, and the command exits 128 plus the signal's number. Before, npm or an installer was left running.
- A relative `home` or `workDir`, or a relative `HOME`, `RUNNER_TEMP` or `TMPDIR`, starts at the current folder. Before, the steps used it from two folders. `..` and repeated separators in an absolute `workDir` are now normalized in every step, as those in `home` were. `planInstall` refuses an empty `home` or `workDir` as `usage`, and an empty `HOME` means the home folder in the user's record.
- The error of a program that ran out of time, or that a signal ended, says so before the program's own text.
