//! Show what installing each harness would do on this machine, without
//! running anything: the lines `agent-install <harness> --dry-run` prints.
//!
//! Run with `cargo run --example install_plan`.

use agent_install::{HARNESSES, InstallOptions, describe_step, plan_install};

fn main() {
    for harness in HARNESSES {
        println!("# {harness} {}", harness.default_version());
        match plan_install(&InstallOptions::new(harness.as_str())) {
            Ok(plan) => {
                for step in &plan.steps {
                    println!("{}", describe_step(step));
                }
            }
            // On Windows, or on a CPU cursor has no build for.
            Err(err) => println!("refused ({}): {err}", err.kind()),
        }
    }
}
