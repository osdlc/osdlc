//! Each example the README shows is the example file, word for word, after
//! the file's `//!` header.

use std::path::Path;

fn read(path: &str) -> String {
    let full = Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    // A CRLF checkout reads the same as an LF one.
    std::fs::read_to_string(full)
        .expect(path)
        .replace("\r\n", "\n")
}

/// The example's source after its `//!` header and the blank line under it.
fn body(example: &str) -> String {
    let text = read(&format!("examples/{example}.rs"));
    let lines: Vec<&str> = text.lines().skip_while(|l| l.starts_with("//!")).collect();
    assert_eq!(
        lines.first(),
        Some(&""),
        "{example}: a blank line after the header"
    );
    lines[1..].iter().map(|l| format!("{l}\n")).collect()
}

#[test]
fn the_readme_shows_each_example_as_it_is() {
    let readme = read("README.md");
    for example in ["greeter", "help_and_schema", "testing"] {
        let block = format!("```rust,no_run\n{}```\n", body(example));
        assert!(
            readme.contains(&block),
            "README.md does not show examples/{example}.rs as it is"
        );
    }
}
