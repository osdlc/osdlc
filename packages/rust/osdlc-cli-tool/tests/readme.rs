//! The README's code is the examples' code. The greeter is shown whole, word
//! for word after the file's `//!` header. The other examples are shown in
//! excerpts (`rust,ignore` blocks). Each run of lines between blank lines in
//! an excerpt is a run of consecutive lines of one example, and the runs come
//! in the example's order.

use std::path::Path;

fn read(path: &str) -> String {
    let full = Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    // A CRLF checkout reads the same as an LF one.
    std::fs::read_to_string(full)
        .expect(path)
        .replace("\r\n", "\n")
}

#[test]
fn the_readme_shows_the_greeter_whole() {
    let text = read("examples/greeter.rs");
    let body: String = text
        .lines()
        .skip_while(|l| l.starts_with("//!"))
        .skip(1)
        .map(|l| format!("{l}\n"))
        .collect();
    let block = format!("```rust,no_run\n{body}```\n");
    assert!(
        read("README.md").contains(&block),
        "README.md does not show examples/greeter.rs as it is"
    );
}

/// The lines of `text`, trimmed, with blank lines dropped.
fn code_lines(text: &str) -> Vec<&str> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect()
}

/// Whether each run of `excerpt` (lines between blank lines) is consecutive
/// lines of `example`, each run after the one before.
fn is_excerpt_of(excerpt: &str, example: &str) -> bool {
    let theirs = code_lines(example);
    let mut from = 0;
    for run in excerpt.split("\n\n") {
        let run = code_lines(run);
        if run.is_empty() {
            continue;
        }
        match theirs[from..]
            .windows(run.len())
            .position(|w| w == run.as_slice())
        {
            Some(at) => from += at + run.len(),
            None => return false,
        }
    }
    true
}

#[test]
fn each_excerpt_comes_from_an_example() {
    let examples = [
        read("examples/help_and_schema.rs"),
        read("examples/testing.rs"),
    ];
    let readme = read("README.md");
    let mut excerpts = 0;
    for block in readme.split("```rust,ignore\n").skip(1) {
        let block = block.split("```").next().expect("a closed block");
        assert!(
            examples.iter().any(|example| is_excerpt_of(block, example)),
            "an excerpt is not from an example:\n{block}"
        );
        excerpts += 1;
    }
    assert_eq!(excerpts, 2);
}

#[test]
fn a_reordered_excerpt_is_caught() {
    let example = "fn a() {\n    one();\n}\n\nfn b() {\n    two();\n}\n";
    assert!(is_excerpt_of("fn b() {\n    two();\n}\n", example));
    assert!(is_excerpt_of("fn a() {\n\n    two();\n}\n", example));
    assert!(!is_excerpt_of("fn a() {\n    two();\n}\n", example));
    assert!(!is_excerpt_of("fn b() {\n\nfn a() {\n", example));
}
