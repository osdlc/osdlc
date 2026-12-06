//! Look up a few harness facts in the shipped knowledge file.
//!
//! Run with `cargo run -p harness-knowledge --example lookup`.

use harness_knowledge::{
    LookupQuery, config_dir_env, credential_env, fact, load_knowledge, lookup, slug_for,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let k = load_knowledge();
    println!(
        "{} values from {}@{}",
        k.values.len(),
        k.corpus.repo,
        k.corpus.commit
    );

    let query = LookupQuery::default().with_version("0.50.0");
    if let Some(found) = lookup(k, "codex", "skills/user-dirs", &query)? {
        println!(
            "codex skills/user-dirs = {} ({:?})",
            found.value, found.strength
        );
        println!("  basis: {}", found.basis);
    }

    let binary = fact("claude-code", "cli/binary", &LookupQuery::default())?;
    println!("claude-code cli/binary = {binary:?}");

    println!("claude is {:?}", slug_for("claude"));
    println!("codex credentials: {:?}", credential_env("codex")?);
    println!(
        "claude config folder variable: {:?}",
        config_dir_env("claude")?
    );
    Ok(())
}
