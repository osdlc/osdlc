#![doc = include_str!("../README.md")]
//!
//! # Headers are not covered
//!
//! Of the HTTP request, the signature covers the method, the target, the body and the values of
//! the other signing headers (key id, epoch, timestamp, nonce). No other header (`Content-Type`,
//! `Host`, an idempotency key, ...) is protected: a value that matters must be sent in the body or
//! the query.
//!
//! # Order of the checks
//!
//! [`Verifier::verify`] documents the order its checks run in. The axum middleware runs its
//! cheaper checks first; its module docs list them.
#![forbid(unsafe_code)]
#![warn(missing_docs)]

mod canonical;
mod clock;
mod sign;
mod verify;

#[cfg(feature = "reqwest")]
pub mod client;
#[cfg(feature = "axum")]
pub mod middleware;

pub use canonical::{
    CanonicalError, Direction, Parts, body_sha256_hex, canonical_string, check_target,
};
pub use clock::{Clock, ManualClock, SystemClock};
pub use sign::{
    HEADER_EPOCH, HEADER_ID, HEADER_NONCE, HEADER_SIG, HEADER_TS, SignedHeaders, Signer,
    sign_canonical,
};
pub use verify::{
    Presented, ReplayCache, Verified, Verifier, VerifierConfig, VerifyError, VerifyKey,
};
