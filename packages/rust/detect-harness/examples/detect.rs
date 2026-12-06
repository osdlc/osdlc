//! Print what `detect` finds for the current folder, as JSON.
//!
//! ```sh
//! cargo run -p detect-harness --example detect
//! cargo run -p detect-harness --example detect -- --project
//! ```

use detect_harness::{DetectMode, DetectOptions, current, detect, process_env};

fn main() {
    let project = std::env::args().any(|a| a == "--project");
    let options = DetectOptions {
        mode: if project {
            DetectMode::Project
        } else {
            DetectMode::Full
        },
        ..DetectOptions::default()
    };
    let catalog = detect(&options);
    match serde_json::to_string_pretty(&catalog) {
        Ok(json) => println!("{json}"),
        Err(e) => eprintln!("could not write the catalog: {e}"),
    }
    if let Some(inside) = current(&process_env()) {
        eprintln!("running inside {} ({})", inside.harness, inside.evidence);
    }
}
