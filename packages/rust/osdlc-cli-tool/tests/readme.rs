//! The README's code is the examples' code. The greeter is shown whole, word
//! for word after the file's `//!` header. The other examples are shown in
//! excerpts (`rust,ignore` blocks), each line of which is a line of the file.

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
        let lines: Vec<&str> = block
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        let source = examples.iter().find(|example| {
            let theirs: Vec<&str> = example.lines().map(str::trim).collect();
            lines.iter().all(|line| theirs.contains(line))
        });
        assert!(
            source.is_some(),
            "an excerpt is not from an example:\n{block}"
        );
        excerpts += 1;
    }
    assert_eq!(excerpts, 2);
}
