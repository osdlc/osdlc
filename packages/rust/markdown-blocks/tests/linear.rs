//! Inputs that made an earlier version quadratic: nested list items on one
//! line, where each marker rescanned the rest of the line for a thematic break,
//! and blank lines after them, which each walked every open item. The work a
//! paragraph does when it closes (definitions, setext underlines, table
//! lookahead) is timed too. The bound holds for a debug build, which `cargo
//! test` makes: there the old code took over 10 s on the largest sizes. In a
//! release build the old one-line case ran in under 5 s at 100,000 and would
//! pass, so the bound guards debug runs. It is wide on purpose: it catches the
//! shape of the cost, not a slowdown. The TypeScript package's `tests/linear.test.ts` runs
//! the same inputs.

use std::time::{Duration, Instant};

use markdown_blocks::{Options, classify_lines};

const SIZES: [usize; 3] = [25_000, 50_000, 100_000];
const BOUND: Duration = Duration::from_secs(10);

fn inputs(n: usize) -> Vec<(&'static str, String)> {
    vec![
        ("nested items on one line", format!("{}x", "- ".repeat(n))),
        (
            "nested items of another bullet",
            format!("{}x", "* ".repeat(n)),
        ),
        (
            "nested items, then blank lines",
            format!("{}x\n{}", "- ".repeat(n), "\n".repeat(n)),
        ),
        (
            "indented nested items",
            (0..n / 20)
                .map(|i| format!("{}- a", "  ".repeat(i)))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        (
            "nested quotes and items, then blank lines",
            format!("{}x\n{}", "> - ".repeat(n / 4), "\n".repeat(n)),
        ),
        (
            "definitions, then a setext underline",
            format!("{}x\n===\n", "[a]: /u\n".repeat(n)),
        ),
        (
            "setext underlines after definitions",
            "[a]: /u\n=\n".repeat(n / 2),
        ),
        (
            "a long paragraph, then a delimiter row",
            format!("{}|-|\n", "a\n".repeat(n)),
        ),
        (
            "delimiter rows that do not match the header",
            format!("a\n{}", "-|-|-\n".repeat(n)),
        ),
        ("a label that never closes", format!("[{}", "x\n".repeat(n))),
    ]
}

#[test]
fn every_input_is_linear() {
    for n in SIZES {
        for (name, source) in inputs(n) {
            let started = Instant::now();
            let lines = classify_lines(&source, &Options::default()).len();
            let elapsed = started.elapsed();
            assert!(lines > 0, "{name}");
            assert!(elapsed < BOUND, "{name} at {n}: {elapsed:?}");
        }
    }
}
