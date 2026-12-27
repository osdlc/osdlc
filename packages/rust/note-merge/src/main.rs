//! `note-merge`, a Git merge driver for Markdown notes. See the crate's README
//! for how to set it up.

use std::ffi::OsString;
use std::path::Path;
use std::process::ExitCode;
use std::{env, fs, io};

use diffy::{ConflictStyle, IncompleteHunkStyle, MergeOptions};
use note_merge::{Clash, FieldRules, Outcome, Place, merge_notes};

const USAGE: &str = "\
usage: note-merge <base> <ours> <theirs> [<marker size>] [<name>]

Merges <ours> and <theirs>, two edits of the note <base>, and writes the result
to <ours>. An empty <base> means the two have no shared version.

As a Git merge driver:
  git config merge.note.driver 'note-merge %O %A %B %L %P'
  echo '*.md merge=note' >> .gitattributes

exit status: 0 merged, 1 conflict (<ours> then has conflict markers),
129 the files could not be read or written, or the arguments are wrong";

/// Git reads a status above 128 as a driver that failed, not as a conflict.
const FAILED: u8 = 129;

fn main() -> ExitCode {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    if args.iter().any(|arg| arg == "--version" || arg == "-V") {
        println!("note-merge {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    if !(3..=5).contains(&args.len()) {
        eprintln!("{USAGE}");
        return ExitCode::from(FAILED);
    }
    let marker = match args.get(3).map(|size| size.to_str().map(str::parse)) {
        None => 7,
        Some(Some(Ok(size))) if size > 0 => size,
        Some(_) => {
            eprintln!("note-merge: the marker size is not a number above 0");
            return ExitCode::from(FAILED);
        }
    };
    let name = args.get(4).unwrap_or(&args[1]).to_string_lossy();
    match run([&args[0], &args[1], &args[2]].map(Path::new), marker, &name) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("note-merge: {name}: {error}");
            ExitCode::from(FAILED)
        }
    }
}

/// Merges the files and writes the second. Gives whether it merged.
fn run(paths: [&Path; 3], marker: usize, name: &str) -> io::Result<bool> {
    let read = |path: &Path| {
        fs::read(path)
            .map_err(|error| io::Error::new(error.kind(), format!("{}: {error}", path.display())))
    };
    let [base, ours, theirs] = [read(paths[0])?, read(paths[1])?, read(paths[2])?];

    let texts = [&base, &ours, &theirs].map(|bytes| std::str::from_utf8(bytes).ok());
    let [Some(base_text), Some(ours_text), Some(theirs_text)] = texts else {
        eprintln!("note-merge: {name}: not UTF-8 text");
        fs::write(paths[1], with_markers(&base, &ours, &theirs, marker))?;
        return Ok(false);
    };
    // Git gives an empty file when the two sides each added the note.
    let shared = (!base_text.is_empty()).then_some(base_text);
    match merge_notes(shared, ours_text, theirs_text, &FieldRules::default()) {
        Outcome::Merged(merged) => {
            if merged.text != ours_text {
                fs::write(paths[1], merged.text)?;
            }
            Ok(true)
        }
        Outcome::Conflict(conflict) => {
            for clash in &conflict.clashes {
                eprintln!("note-merge: {name}{}", describe(clash));
            }
            fs::write(paths[1], with_markers(&base, &ours, &theirs, marker))?;
            Ok(false)
        }
    }
}

fn describe(clash: &Clash) -> String {
    let line = clash
        .ours
        .as_ref()
        .map(|excerpt| format!(":{}", excerpt.line))
        .unwrap_or_default();
    let place = match &clash.place {
        Place::Field(key) => format!("{key}: "),
        _ => String::new(),
    };
    format!("{line}: {place}{}", clash.reason)
}

/// The note with both versions and the base between conflict markers: line by
/// line where the lines clash, or whole when they do not and the conflict is
/// one that lines cannot show.
fn with_markers(base: &[u8], ours: &[u8], theirs: &[u8], size: usize) -> Vec<u8> {
    let merged = MergeOptions::new()
        .set_conflict_marker_length(size)
        .set_conflict_style(ConflictStyle::Diff3)
        .set_incomplete_hunk_style(IncompleteHunkStyle::Git)
        .merge_bytes(base, ours, theirs);
    let Ok(_) = merged else {
        return merged.unwrap_err();
    };
    let mut out = Vec::new();
    for (mark, label, text) in [
        (b'<', " ours", ours),
        (b'|', " original", base),
        (b'=', "", theirs),
        (b'>', " theirs", &[][..]),
    ] {
        out.extend(vec![mark; size]);
        out.extend(label.as_bytes());
        out.push(b'\n');
        out.extend(text);
        if !text.is_empty() && !text.ends_with(b"\n") {
            out.push(b'\n');
        }
    }
    out
}
