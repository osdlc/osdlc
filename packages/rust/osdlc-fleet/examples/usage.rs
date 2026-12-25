//! The README's example: directories for one vendor, from injected roots so it
//! runs the same on every machine.

use fleet::{BaseDirs, Fleet};

fn main() -> Result<(), fleet::FleetError> {
    let fleet = Fleet::with_base_dirs("com.example", BaseDirs::rooted("/stub"))?;

    let cache = fleet
        .suite("acme")?
        .cache()
        .scoped("vaults", "v7")?
        .app("vault-search")?;
    println!("{}", cache.path().display());

    // The same, read from the environment: `Fleet::new("com.example")` for a GUI
    // app, `Fleet::cli("com.example")` for a CLI tool.
    Ok(())
}
