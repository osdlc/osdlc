//! Put an axum app on the local network safely: listen settings, minted tokens,
//! a request guard with grants and access contexts, a route permission table,
//! interface enumeration and a server that can be stopped.
//!
//! Start with [`serve`] for one server behind a token, or [`SharingRuntime`]
//! for an app whose settings page turns sharing on and off. The guard's order
//! of checks is in [`guard`]. The README has the full picture.
#![forbid(unsafe_code)]

mod attempts;
mod config;
mod conn;
pub mod context;
mod devices;
pub mod guard;
mod interfaces;
mod origin;
mod pairing;
pub mod permissions;
mod response;
pub mod runtime;
mod serve;
#[cfg(test)]
mod test_support;
mod tls;
pub mod token;

pub use config::{Listen, WebAccessConfig};
pub use context::{AccessContext, Grant};
pub use devices::{Device, DevicesError};
pub use guard::{
    ConnectionCut, Denial, DenialReason, GuardPolicy, GuardState, OverTls, PublicHost, Tokens,
    TokensError, normalize_public_host, origin_matches_host, origin_matches_public_host,
};
pub use interfaces::{InterfaceAddr, interfaces};
pub use origin::{is_local_authority, is_local_origin};
pub use pairing::{PAIR_PATH, PairingCode};
pub use permissions::{HostPolicy, RouteRule, host_policy_layer};
pub use runtime::{ConfigStore, RuntimeError, ShareUrls, SharingRuntime, WebAccessStatus};
pub use serve::{ServeError, ServeOptions, ServerHandle, serve, serve_opts, share_url};
pub use tls::Tls;
#[cfg(feature = "tls")]
pub use tls::TlsError;
pub use token::{Token, TokenError};

// Runs the README's and the guide's code blocks as doc-tests, so they stay true.
#[doc = include_str!("../README.md")]
#[cfg(doctest)]
pub struct ReadmeDoctests;

#[doc = include_str!("../docs/guide.md")]
#[cfg(doctest)]
pub struct GuideDoctests;
