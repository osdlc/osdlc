//! Prints the lines of a note that are not code, HTML or frontmatter, with
//! their kind and containers.
//!
//! ```sh
//! cargo run -p markdown-blocks --example markdown_blocks_lines
//! ```

use markdown_blocks::{LineKind, Options, lines};

fn main() {
    let note = "---\ntitle: Example\n---\n# Heading\n\n> quoted\nlazy\n\n```\n# not a heading\n```\n\n- item\n  more\n";
    let skip = [
        LineKind::Frontmatter,
        LineKind::CodeFence,
        LineKind::FencedCode,
        LineKind::Html,
    ];
    for line in lines(note, &Options::default(), &skip) {
        println!(
            "{:>2} {:<16} {} containers{} {:?}",
            line.index,
            line.info.kind,
            line.info.containers().len(),
            if line.info.lazy { ", lazy" } else { "" },
            line.text
        );
    }
}
