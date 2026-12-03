---
"@osdlc/cli-tool": minor
---

A command can say what a shared exit code means for it. An `exits` entry for 0, 1, 2 or a shared failure code 22-25 now replaces that code's shared line in `help --full` and in the help JSON, so each code is listed once: the shared codes in order, then the command's own. Before, an entry for 1 added a second line for 1, and 0, 2 and 22-25 were refused. The entry changes only the help, never the code a run exits with, and its wording must still cover the shared meaning: an entry for 1 ends with "or any other failure", since any thrown error exits 1. Codes that are not shared must still be in 10-63. Commands that already declare 1 (`config explain`, and some in other tools) now show one line for it instead of two; `config explain`'s line now ends with "or any other failure".
