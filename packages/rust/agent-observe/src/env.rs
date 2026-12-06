//! Where environment variables are read from. The TypeScript twin takes a
//! `Record<string, string | undefined>` that defaults to `process.env`; here a
//! reader takes any [`EnvSource`]: a map, [`ProcessEnv`], or a closure in
//! [`EnvFn`].

use std::collections::{BTreeMap, HashMap};
use std::hash::BuildHasher;

/// Something that holds environment variables by name.
pub trait EnvSource {
    /// The value of `name`, or `None` when it is unset.
    fn var(&self, name: &str) -> Option<String>;
}

/// This process's environment. A value that is not valid Unicode reads as
/// unset, as no tag this crate reads can hold one.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ProcessEnv;

impl EnvSource for ProcessEnv {
    fn var(&self, name: &str) -> Option<String> {
        std::env::var(name).ok()
    }
}

impl<S: BuildHasher> EnvSource for HashMap<String, String, S> {
    fn var(&self, name: &str) -> Option<String> {
        self.get(name).cloned()
    }
}

impl EnvSource for BTreeMap<String, String> {
    fn var(&self, name: &str) -> Option<String> {
        self.get(name).cloned()
    }
}

impl<S: BuildHasher> EnvSource for HashMap<&str, &str, S> {
    fn var(&self, name: &str) -> Option<String> {
        self.get(name).map(|v| (*v).to_string())
    }
}

impl EnvSource for BTreeMap<&str, &str> {
    fn var(&self, name: &str) -> Option<String> {
        self.get(name).map(|v| (*v).to_string())
    }
}

impl<T: EnvSource + ?Sized> EnvSource for &T {
    fn var(&self, name: &str) -> Option<String> {
        (**self).var(name)
    }
}

/// An [`EnvSource`] that asks a closure.
///
/// ```
/// use agent_observe::{correlation_from_env, EnvFn};
///
/// let env = EnvFn(|name: &str| (name == "OBSERVE_RUN").then(|| "r-1".to_string()));
/// assert_eq!(correlation_from_env(&env).run.as_deref(), Some("r-1"));
/// ```
#[derive(Debug, Clone, Copy)]
pub struct EnvFn<F>(pub F);

impl<F: Fn(&str) -> Option<String>> EnvSource for EnvFn<F> {
    fn var(&self, name: &str) -> Option<String> {
        (self.0)(name)
    }
}
