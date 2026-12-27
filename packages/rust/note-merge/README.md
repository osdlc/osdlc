# note-merge

Merge two edits to one Markdown note, for Rust and for Git.

Two devices, or two people, change the same note from the same earlier
version. note-merge takes that earlier version and both edits. It gives one
note that holds every edit, with a list of what came from where. When the edits
cannot both hold, it says so and gives all three versions back. It never picks
a winner, and it never mixes two edits to the same words.

It is for notes apps, sync tools and Git repositories of notes, where a wrong
merge that nobody notices is worse than a question.

| Edits                                                          | Result                 |
| -------------------------------------------------------------- | ---------------------- |
| One ticks a box, the other rewords the task                    | merged                 |
| Each changes another word of one long line                     | merged                 |
| Each changes another front matter field, on lines side by side | merged                 |
| Each adds a tag                                                | merged, both tags kept |
| `100 dollars` became `150 dollars` and `200 dollars`           | conflict               |
| `100 dollars` became `150 dollars` and `100 euros`             | conflict               |
| One deletes a paragraph, the other edits it                    | conflict               |
| Both add a different line at the same place                    | conflict               |
| Two different notes with no shared version                     | conflict               |

## Install

```sh
cargo add note-merge
```

The Git merge driver is a program in the same crate:

```sh
cargo install note-merge
```

## Quick start

```rust
use note_merge::{FieldRules, Outcome, merge_notes};

let base = "---\ntags: [home]\n---\n- [ ] Call the plumber\n";
let ours = "---\ntags: [home, urgent]\n---\n- [ ] Call the plumber today\n";
let theirs = "---\ntags: [home, water]\n---\n- [x] Call the plumber\n";

match merge_notes(Some(base), ours, theirs, &FieldRules::default()) {
    Outcome::Merged(merged) => {
        assert_eq!(
            merged.text,
            "---\ntags: [home, urgent, water]\n---\n- [x] Call the plumber today\n"
        );
        for change in &merged.changes {
            println!("line {}: {:?} {:?}", change.line, change.side, change.after);
        }
    }
    Outcome::Conflict(conflict) => {
        for clash in &conflict.clashes {
            println!("{:?}: {}", clash.place, clash.reason);
        }
    }
}
```

`merged.changes` is there so that a merge is never silent. Show it as one line,
such as "merged with changes from the laptop", and keep it in the history.

`examples/merge.rs` merges three files and prints the changes or the clashes:
`cargo run -p note-merge --example merge -- base.md ours.md theirs.md`.

## With no shared version

Pass `None` for the base when there is none, such as for a daily note that two
devices each created. If both texts are the same, that is the result. If not,
it is a conflict with the reason `NoBase`: nothing says what either side
changed, so the two are not mixed. Keep both.

## How it merges

1. **Front matter, by key.** A field that one side changed takes that value.
   Then the text is merged by lines, so comments, quotes and key order stay.
   Where lines clash, words are tried, and then the changed fields are written
   into one side with [`yaml-splice`](https://crates.io/crates/yaml-splice).
   The result must read back as exactly the merged fields, with every comment
   from both sides. If no text does, that is a conflict.
2. **Body, by lines.** Edits to different lines merge.
3. **Which line became which.** Where a side changed several lines, each new
   paragraph or list item is matched to an old one. It must keep at least half
   of the old words, or be the old one with words cut. So a tick goes on the
   reworded task, not on one added above it. When it is not clear which new line
   is the old one, an edit of the other side there is a conflict. So is an edit
   to a line that the other side put something else in place of. When one side
   moved text, an edit of the other in or beside it is a conflict, and one
   between the old and the new place is too if the two are near.
4. **Body, by words, where lines clash.** Words are compared only between an old
   line and the new one it became. Two edits must have an unchanged word between
   them, a new block such as a list item, or a mark that ends a part: a comma, a
   full stop or a `|`. White space is not enough, and neither is a mark that
   belongs to a word: with `**100** dollars`, `**150** dollars` and
   `**100** euros` clash. Beside an edit that splits or joins lines, only a word
   or a new block will do. A number, a date such as `2026-12-26`, a link target
   and a code span each count as one word. Fenced code is not merged by words.
5. **Checks on the merged body.** It is a conflict when a line is there twice
   that each version has once, when a code fence is left open, or when markers
   of an earlier conflict are still there.

The edits are found by [`diffy`](https://crates.io/crates/diffy).

## Rules for fields

| Rule                                                       | Two different edits                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------ |
| `One` (the default)                                        | conflict                                                     |
| `Set` (the default for `tags`, `aliases` and `cssclasses`) | keeps what either side added, drops what either side removed |
| `Largest`                                                  | takes the larger number, or the later date in one format     |

```rust
use note_merge::{FieldRule, FieldRules};

let rules = FieldRules::default()
    .with("updated", FieldRule::Largest)
    .with("authors", FieldRule::Set);
```

`merge_fields` applies the same rules to two `yaml_splice::Mapping`s, for a
record that has no text. It also takes no base: then a field that only one side
has is kept, and two different values are a conflict.

## As a Git merge driver

Tell Git about the driver once, and name the files in `.gitattributes`:

```sh
git config --global merge.note.name "Markdown notes"
git config --global merge.note.driver "note-merge %O %A %B %L %P"
echo "*.md merge=note" >> .gitattributes
```

A clean merge needs nothing from you. On a conflict, Git stops as it always
does. The file has the usual conflict markers with the base between them, and
the reason is printed. Some conflicts cannot be shown line by line, such as the
same text added in two places. The file then has both whole notes between the
markers.

## What it guarantees

- The same three texts always give the same bytes. Swapping the two sides gives
  the same bytes too, so two devices that merge the same pair agree.
- Text that nobody edited keeps its bytes, line endings and byte-order mark
  included. When one side only rewrote every line ending, the merged note gets
  the new ones.

## What it does not do

- **Meaning.** Two edits can each be right and wrong together, in different
  sentences. Or both can say the same thing in other words, and the merged note
  then says it twice. No text merge sees that. The list of changes is there for
  it.
- **A task that became another one.** With half of its words the same, a line
  counts as reworded. If one side ticks `Call Sam` and the other makes it
  `Call Bob`, the merged note has `Call Bob` ticked. The list of changes shows
  both edits.
- **Abbreviations.** A full stop ends a part, also in `Dr. Smith`. One side's
  `Prof. Smith` and the other's `Dr. Jones` give `Prof. Jones`.
- **Other notes.** A link that no longer leads anywhere, or a rule for a type of
  note, is for the caller to check on the merged text.
- **Deleted and moved notes,** which are not a question of text.
- **Other formats,** such as TOML front matter or JSON Canvas. A TOML block
  merges as text.
- **A reworded sentence in a script without spaces,** such as Chinese or
  Japanese. A run of such text counts as one word, so two edits in it are a
  conflict.

The crate does no I/O. Only the program reads and writes files.

## License

MIT OR Apache-2.0.
