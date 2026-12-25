//! Every public item declares its stability, the README's Stability section
//! names every one, and the tests that the README names exist.

const LIB: &str = include_str!("../src/lib.rs");
const README: &str = include_str!("../README.md");

/// Top-level public items, by name: `pub fn`, `pub struct`, `pub enum` and
/// `macro_rules!` (written `env_vars!`), each with its doc block.
fn public_items() -> Vec<(String, String)> {
    let lines: Vec<&str> = LIB.lines().collect();
    let mut items = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let name = ["pub fn ", "pub struct ", "pub enum ", "macro_rules! "]
            .iter()
            .find_map(|prefix| line.strip_prefix(prefix))
            .map(|rest| {
                let end = rest
                    .find(|c: char| !(c.is_alphanumeric() || c == '_'))
                    .unwrap_or(rest.len());
                let name = &rest[..end];
                if line.starts_with("macro_rules!") {
                    format!("{name}!")
                } else {
                    name.to_string()
                }
            });
        let Some(name) = name else { continue };
        let docs: Vec<&str> = lines[..i]
            .iter()
            .rev()
            .take_while(|l| l.starts_with("///") || l.starts_with("#["))
            .copied()
            .collect();
        items.push((name, docs.join("\n")));
    }
    items
}

#[test]
fn every_public_item_declares_its_stability() {
    let items = public_items();
    assert!(items.len() >= 13, "found only {items:?}");
    for (name, docs) in &items {
        assert!(
            docs.contains("**Stability:**"),
            "{name} has no **Stability:** line in its docs"
        );
    }
}

#[test]
fn the_readme_lists_every_public_item() {
    let section = README
        .split("## Stability")
        .nth(1)
        .expect("README has a Stability section")
        .split("\n## ")
        .next()
        .unwrap();
    for (name, _) in public_items() {
        assert!(
            section.contains(&format!("`{name}`")),
            "README Stability section does not name `{name}`"
        );
    }
}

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
