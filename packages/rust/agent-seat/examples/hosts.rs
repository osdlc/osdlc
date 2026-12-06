//! List every built-in host: whether it is available on this machine, and
//! the parts it fulfils. Then print the tmux argv a command request would
//! run. Opens nothing.
//!
//! ```sh
//! cargo run -p agent-seat --example hosts
//! ```

use agent_seat::hosts::tmux::tmux_create_argv;
use agent_seat::{CommandRequest, HOST_PARTS, HostRegistryOptions, has_part, host_registry};

fn main() {
    let registry = host_registry(HostRegistryOptions::new(std::env::temp_dir()));
    for (name, host) in registry.iter() {
        let parts: Vec<&str> = HOST_PARTS
            .into_iter()
            .filter(|p| has_part(host, *p))
            .map(|p| p.as_str())
            .collect();
        let state = if host.available() {
            "available"
        } else {
            "absent"
        };
        println!("{:<10} {state:<9} {}", name.as_str(), parts.join(", "));
    }

    let req = CommandRequest {
        cwd: ".".into(),
        argv: vec!["claude".into()],
        title: "review".into(),
        ..CommandRequest::default()
    };
    match tmux_create_argv(&req) {
        Ok(argv) => println!("\ntmux {}", argv.join(" ")),
        Err(e) => eprintln!("could not build the tmux argv: {e}"),
    }
}
