//! Plan one call spec for every built-in agent and print the command line
//! and the capability notes each would run with. Nothing is spawned. Run it
//! with `cargo run --example plan`.

use osdlc_agent_call::{
    AgentCallSpec, BUILTIN_AGENTS, CommandOptions, Limits, PermissionMode, PermissionSpec,
    adapter_for, plan_call,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let spec = AgentCallSpec {
        permissions: Some(PermissionSpec {
            mode: Some(PermissionMode::ReadOnly),
            ..PermissionSpec::default()
        }),
        limits: Some(Limits { max_turns: Some(4) }),
        ..AgentCallSpec::new("List the TODO comments in src/.")
    };
    for name in BUILTIN_AGENTS {
        let adapter = adapter_for(name, CommandOptions::default());
        let planned = plan_call(adapter.as_ref(), &spec)?;
        println!("{name}: {}", serde_json::to_string(&planned.argv)?);
        for note in &planned.notes {
            println!(
                "  {} ({}): {}",
                note.field,
                note.support.as_str(),
                note.detail
            );
        }
    }
    Ok(())
}
