//! The one policy for opening a host's workspace before a launch: when the
//! caller's setting is on and the host fulfils the optional
//! [`OpenWorkspacePart`], call it before `session` or `terminal`. `send`,
//! `find` and `focus` never come through here.

#[cfg(doc)]
use crate::contract::OpenWorkspacePart;
use crate::contract::{Host, HostError};

/// Opens a workspace for `cwd` on `host` when `enabled` and the host can; a
/// host without the part is left alone. `notice` hears what is about to
/// happen before a slow open starts.
///
/// # Errors
/// The host's [`HostError`] when it cannot open one.
pub fn ensure_workspace(
    host: &dyn Host,
    cwd: &str,
    enabled: bool,
    notice: &mut dyn FnMut(&str),
) -> Result<(), HostError> {
    if !enabled {
        return Ok(());
    }
    let Some(part) = host.open_workspace_part() else {
        return Ok(());
    };
    part.open_workspace(cwd, notice).map(|_| ())
}
