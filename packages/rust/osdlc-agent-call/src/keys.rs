//! Several API keys for one agent: [`parse_key_list`], [`KeyRing`] and
//! [`call_with_keys`]. A key that is rejected or out of credit is passed over
//! and not tried again.
//!
//! Experimental, as [`FailureCause`] is: the causes that retire a key come
//! from the adapters' failure classification.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::failure::FailureCause;
use crate::run::AgentResult;
use crate::spec::AgentCallSpec;

/// Splits a list of API keys held in one value, such as a CI secret set to
/// `work-key,personal-key`: commas and ASCII whitespace (space, tab, line
/// feed, vertical tab, form feed, carriage return) separate keys, and empty
/// entries are dropped. Other characters, a byte-order mark or a no-break
/// space among them, stay part of the key. A single key, with or
/// without stray whitespace around it, gives a list of one. `None` and a
/// value with no key give an empty list.
///
/// An API key never holds a comma or whitespace, so the split cannot cut one.
///
/// Experimental.
pub fn parse_key_list(value: Option<&str>) -> Vec<String> {
    value
        .unwrap_or("")
        .split([',', ' ', '\t', '\n', '\x0B', '\x0C', '\r'])
        .filter(|key| !key.is_empty())
        .map(str::to_string)
        .collect()
}

/// Why a key was retired: `auth` (rejected) or `quota` (out of credit). Only
/// these two retire a key; see [`KeyRing`].
///
/// Experimental.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RetireCause {
    /// The key was rejected.
    Auth,
    /// The key's account is out of credit or quota.
    Quota,
}

impl RetireCause {
    /// The cause on a failed result that retires its key, if any.
    fn of(result: &AgentResult) -> Option<Self> {
        match result.error.as_ref()?.cause.as_ref()? {
            FailureCause::Auth => Some(Self::Auth),
            FailureCause::Quota => Some(Self::Quota),
            _ => None,
        }
    }
}

/// A key the ring stopped using. `position` counts from 1, in the order the
/// keys were given, so a warning can name the key without showing it.
///
/// Experimental.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RetiredKey {
    /// The key's place in the list, from 1.
    pub position: usize,
    /// Why it was retired.
    pub cause: RetireCause,
}

/// API keys for one environment variable, in priority order, and which of
/// them still work.
///
/// A key is retired when a run with it fails for `auth` or `quota` (see
/// [`FailureCause`]): it will fail the same way on every later run, so the
/// ring never offers it again. A rate limit, a timeout or any other failure
/// does not retire a key, since the next run may succeed with the same key.
///
/// Keep one ring for as long as the keys are the same, such as one process's
/// life, and pass it to each [`call_with_keys`]: a key found dead on the
/// first call is not tried on the second.
///
/// Experimental.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyRing {
    variable: String,
    keys: Vec<String>,
    retired: BTreeMap<usize, RetireCause>,
}

impl KeyRing {
    /// A ring of `keys`, passed to the agent in the environment variable
    /// `variable`, such as `ANTHROPIC_API_KEY`.
    pub fn new(variable: impl Into<String>, keys: Vec<String>) -> Self {
        Self {
            variable: variable.into(),
            keys,
            retired: BTreeMap::new(),
        }
    }

    /// The environment variable each key is passed in.
    pub fn variable(&self) -> &str {
        &self.variable
    }

    /// How many keys the ring holds, retired ones included.
    pub fn size(&self) -> usize {
        self.keys.len()
    }

    /// The first key not retired, with its position, or `None` when every
    /// key is retired.
    pub fn current(&self) -> Option<(usize, &str)> {
        self.keys
            .iter()
            .enumerate()
            .map(|(i, key)| (i + 1, key.as_str()))
            .find(|(position, _)| !self.retired.contains_key(position))
    }

    /// Stops offering the key at `position`. Retiring a key twice keeps the
    /// first cause, and a position the ring does not hold is ignored.
    pub fn retire(&mut self, position: usize, cause: RetireCause) {
        if (1..=self.keys.len()).contains(&position) {
            self.retired.entry(position).or_insert(cause);
        }
    }

    /// The retired keys, by position.
    pub fn retired(&self) -> Vec<RetiredKey> {
        self.retired
            .iter()
            .map(|(&position, &cause)| RetiredKey { position, cause })
            .collect()
    }
}

/// What [`call_with_keys`] did.
///
/// Experimental.
#[derive(Debug, Clone, PartialEq)]
pub struct KeyedCall {
    /// The last run's result. `None` when nothing ran because every key in
    /// the ring was already retired.
    pub result: Option<AgentResult>,
    /// The position of the key the last run used; `None` when nothing ran.
    pub position: Option<usize>,
    /// The keys this call retired, in the order it tried them.
    pub passed_over: Vec<RetiredKey>,
    /// Every key in the ring is now retired: later calls will run nothing.
    pub exhausted: bool,
}

/// Runs `call` with the ring's first working key set in `spec.env` under
/// [`KeyRing::variable`]. When the run fails for `auth` or `quota`, retires
/// that key and runs again with the next one; any other result, success or
/// failure, is returned as it is. Each run gets the spec's own `env` plus the
/// key, which wins over an inherited value of the same name.
///
/// `call` is usually `|s| call_agent(adapter, s, CallOptions::default())`.
///
/// A ring with no keys runs nothing and returns `exhausted: true`; a host
/// with no key to give should call the agent directly, so the CLI falls back
/// to its own login.
///
/// Experimental.
///
/// # Errors
/// The first `Err` `call` returns, as it is. The keys retired before it stay
/// retired.
pub fn call_with_keys<E>(
    ring: &mut KeyRing,
    spec: &AgentCallSpec,
    mut call: impl FnMut(&AgentCallSpec) -> Result<AgentResult, E>,
) -> Result<KeyedCall, E> {
    let mut passed_over = Vec::new();
    let mut result = None;
    let mut position = None;
    while let Some((at, key)) = ring.current() {
        let mut keyed = spec.clone();
        keyed
            .env
            .get_or_insert_with(Default::default)
            .insert(ring.variable.clone(), key.to_string());
        position = Some(at);
        let run = call(&keyed)?;
        let cause = RetireCause::of(&run);
        result = Some(run);
        let Some(cause) = cause else { break };
        ring.retire(at, cause);
        passed_over.push(RetiredKey {
            position: at,
            cause,
        });
    }
    Ok(KeyedCall {
        result,
        position,
        passed_over,
        exhausted: ring.current().is_none(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retire_ignores_a_position_the_ring_does_not_hold_and_keeps_the_first_cause() {
        let mut ring = KeyRing::new("K", vec!["a".into(), "b".into()]);
        ring.retire(0, RetireCause::Auth);
        ring.retire(3, RetireCause::Auth);
        assert!(ring.retired().is_empty());
        ring.retire(1, RetireCause::Quota);
        ring.retire(1, RetireCause::Auth);
        assert_eq!(
            ring.retired(),
            vec![RetiredKey {
                position: 1,
                cause: RetireCause::Quota
            }]
        );
        assert_eq!(ring.current(), Some((2, "b")));
        assert_eq!(ring.size(), 2);
        assert_eq!(ring.variable(), "K");
    }

    #[test]
    fn an_err_from_the_run_is_returned_as_it_is() {
        let mut ring = KeyRing::new("K", vec!["a".into()]);
        let spec = AgentCallSpec::new("x");
        let got = call_with_keys(&mut ring, &spec, |_| Err::<AgentResult, _>("boom"));
        assert_eq!(got, Err("boom"));
        assert_eq!(ring.current(), Some((1, "a")));
    }
}
