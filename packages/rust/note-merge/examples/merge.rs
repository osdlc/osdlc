//! Merges three files and prints the merged note, or what clashes.
//!
//! ```sh
//! cargo run -p note-merge --example merge -- base.md ours.md theirs.md
//! ```
//!
//! With two files there is no shared version.

use std::{env, fs};

use note_merge::{FieldRules, Outcome, merge_notes};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let files = env::args()
        .skip(1)
        .map(fs::read_to_string)
        .collect::<Result<Vec<_>, _>>()?;
    let (base, ours, theirs) = match files.as_slice() {
        [base, ours, theirs] => (Some(base.as_str()), ours, theirs),
        [ours, theirs] => (None, ours, theirs),
        _ => return Err("give two or three files: [base] ours theirs".into()),
    };
    match merge_notes(base, ours, theirs, &FieldRules::default()) {
        Outcome::Merged(merged) => {
            for change in &merged.changes {
                eprintln!(
                    "line {}, {:?}: {:?} -> {:?}",
                    change.line, change.side, change.before, change.after
                );
            }
            print!("{}", merged.text);
        }
        Outcome::Conflict(conflict) => {
            for clash in &conflict.clashes {
                println!("{:?}: {}", clash.place, clash.reason);
                for (name, excerpt) in [
                    ("base", &clash.base),
                    ("ours", &clash.ours),
                    ("theirs", &clash.theirs),
                ] {
                    if let Some(excerpt) = excerpt {
                        println!("  {name}, line {}: {:?}", excerpt.line, excerpt.text);
                    }
                }
            }
        }
    }
    Ok(())
}
