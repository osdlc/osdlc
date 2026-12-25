//! The tests that the README names exist.

const LIB: &str = include_str!("../src/lib.rs");
const README: &str = include_str!("../README.md");

/// Whether `source` has a line `fn <name>() {` after a `#[test]`, with no other
/// `fn` in between.
fn is_test(source: &str, name: &str) -> bool {
    let signature = format!("fn {name}() {{");
    let mut in_test = false;
    for line in source.lines().map(str::trim) {
        if in_test && line == signature {
            return true;
        }
        in_test = line == "#[test]" || (in_test && !line.contains("fn "));
    }
    false
}

/// The README's "Which test shows what" table names only tests that exist.
#[test]
fn the_readme_names_tests_that_exist() {
    let sources = [
        LIB,
        include_str!("conformance.rs"),
        include_str!("temp_dir.rs"),
    ];
    let table = README
        .split("## Which test shows what")
        .nth(1)
        .expect("README has a table of tests")
        .split("\n## ")
        .next()
        .unwrap();
    let mut named = 0;
    for row in table.lines().filter(|line| line.starts_with("| ")) {
        // The last cell lists the tests, each in backticks.
        let cell = row.trim_end_matches(" |").rsplit(" | ").next().unwrap();
        for name in cell.split('`').skip(1).step_by(2) {
            assert!(
                sources.iter().any(|source| is_test(source, name)),
                "the README names a test that does not exist: {name}"
            );
            named += 1;
        }
    }
    assert!(named > 0, "no test name found in the README's table");
}
