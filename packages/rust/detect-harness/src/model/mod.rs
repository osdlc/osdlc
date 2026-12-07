//! Read one plugin folder into a typed model.
//!
//! **Experimental**: the plugin model is the start of a harness-neutral
//! surface for import and translation. Its shape will change (a
//! `HarnessSurface` with provenance and agents is planned), and so may this
//! module's exports.

mod control_plane;
mod derive;
mod schema;

pub use control_plane::{
    ClaudeControlPlane, ControlPlaneOptions, read_claude_control_plane, read_plugin_control_plane,
};
pub use derive::{ReadPluginError, ReadPluginOptions, read_plugin};
pub use schema::*;

pub use crate::read::redact::REDACTED;
