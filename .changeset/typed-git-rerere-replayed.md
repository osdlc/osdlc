---
"@osdlc/typed-git": minor
---

A conflict from `merge`, `rebase` or `rebaseContinue` carries
`rerereReplayed`, the paths git's rerere says it resolved from a recorded
resolution, when there are any. Under `rerere.autoUpdate=false` this is the
only positive word that a path was replayed: it stays unmerged in the index,
and a binary or `-merge` conflict rerere never tracks is also absent from
`git rerere remaining`.

The list is git's words as printed, and git prints paths unquoted, so a file
whose name holds a newline can put a line for another path on stderr. The doc
says to check the conflicted paths from a `-z` listing first, and after
`rebaseContinue` the paths that conflicted at the rebase's earlier stops too,
and to ignore the list when any holds a newline or a carriage return.

`lsFilesUnmerged` no longer drops a row whose path holds a newline or a
carriage return.

`checkAttr(attrs, paths)` reads `.gitattributes` as git does, through
`git check-attr --stdin -z`: a `{ path, attr, value }` row per path and
attribute, with paths on stdin so a name holding a newline is read as written.
An attribute name that starts with `-` is refused before git runs.
