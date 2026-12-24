---
"@osdlc/command-seam": patch
---

`which` no longer finds two files that a spawn would not run:

- A name that ends in a separator, such as `bin/tool/` or `bin/tool/.`, names a folder. `which` dropped that end and returned the file `bin/tool`.
- With `platform: 'win32'` and `absolutePathOnly` on a POSIX host, a `PATH` entry with a drive found a file in the current folder whose name is the whole Windows path, `C:\bin\git.EXE`. It now finds nothing there.
