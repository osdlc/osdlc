//! Inputs that made an earlier version quadratic: nested list items on one
//! line, where each marker rescanned the rest of the line for a thematic break,
//! and blank lines after them, which each walked every open item. A quadratic
//! pass takes seconds on the largest size even in a release build; a linear one
//! takes milliseconds. The bound is wide on purpose: it catches the shape of the
//! cost, not a slowdown. The TypeScript package's `tests/linear.test.ts` runs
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
