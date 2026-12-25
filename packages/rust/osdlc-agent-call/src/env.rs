//! The child process's environment, built from the parent's and the spec.

use std::ffi::{OsStr, OsString};

use indexmap::IndexMap;

use crate::spec::{AgentCallSpec, InheritEnv};

/// Names a CLI usually needs to start. Never added for you: put them in
/// [`AgentCallSpec::inherit_env`] with the agent's own key, as in
/// `InheritEnv::only(BASELINE_ENV.iter().copied().chain(["ANTHROPIC_API_KEY"]))`.
pub const BASELINE_ENV: [&str; 20] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LANGUAGE",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "TZ",
    "TMPDIR",
    "TMP",
    "TEMP",
    "USERPROFILE",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
];

/// Windows names match in any case, so they are compared upper-cased there.
fn fold(name: &OsStr, windows: bool) -> OsString {
    if windows {
        OsString::from(name.to_string_lossy().to_uppercase())
    } else {
        name.to_os_string()
    }
}

/// The names an [`InheritEnv::Only`] or `unset_env` list holds, where an
/// entry that ends in `*` is a prefix.
struct NameMatcher {
    names: Vec<OsString>,
    prefixes: Vec<OsString>,
}

impl NameMatcher {
    fn new(entries: &[String], windows: bool) -> Self {
        Self {
            names: entries
                .iter()
                .map(|e| fold(OsStr::new(e), windows))
                .collect(),
            prefixes: entries
                .iter()
                .filter_map(|e| e.strip_suffix('*'))
                .map(|p| fold(OsStr::new(p), windows))
                .collect(),
        }
    }

    /// Whether `folded`, a name already folded, is in the list.
    fn holds(&self, folded: &OsStr) -> bool {
        self.names.iter().any(|n| n == folded)
            || self
                .prefixes
                .iter()
                .any(|p| folded.as_encoded_bytes().starts_with(p.as_encoded_bytes()))
    }
}

/// Whether this build targets Windows, where variable names match in any
/// case.
pub(crate) const WINDOWS: bool = cfg!(windows);

/// The child process's environment, built in the order documented on
/// [`AgentCallSpec::inherit_env`]: the parent's variables, filtered by
/// `inherit_env`, less `unset_env`, then `planned_env` (`spec.env` with the
/// adapter's variables laid over it, as on
/// [`PlannedCall::env`](crate::PlannedCall::env)), each value passed through
/// `resolve` (the temp-dir substitution). With `windows`, names match in any
/// case, and a planned `PATH` replaces an inherited `Path`.
///
/// [`call_agent`](crate::call_agent) calls it with the process's
/// environment; it is public so a caller can see the environment a call
/// would get.
pub fn child_env<K, V>(
    parent: impl IntoIterator<Item = (K, V)>,
    spec: &AgentCallSpec,
    planned_env: &IndexMap<String, String>,
    resolve: impl Fn(&str) -> String,
    windows: bool,
) -> Vec<(OsString, OsString)>
where
    K: Into<OsString>,
    V: Into<OsString>,
{
    let keep = match &spec.inherit_env {
        None | Some(InheritEnv::All) => None,
        Some(InheritEnv::Only(names)) => Some(NameMatcher::new(names, windows)),
    };
    let drop = NameMatcher::new(spec.unset_env.as_deref().unwrap_or_default(), windows);
    let mut env: IndexMap<OsString, OsString> = IndexMap::new();
    for (key, value) in parent {
        let (key, value) = (key.into(), value.into());
        let folded = fold(&key, windows);
        if keep.as_ref().is_some_and(|keep| !keep.holds(&folded)) {
            continue;
        }
        if drop.holds(&folded) {
            continue;
        }
        env.insert(key, value);
    }
    for (key, value) in planned_env {
        let key = OsString::from(key);
        let folded = fold(&key, windows);
        // On Windows `Path` and `PATH` are one variable: replace, never duplicate.
        env.retain(|existing, _| *existing == key || fold(existing, windows) != folded);
        env.insert(key, OsString::from(resolve(value)));
    }
    env.into_iter().collect()
}

/// Whether `binary` is a bare name to look up on `PATH`, not a path: it has
/// no `/` (nor `\` on Windows).
pub(crate) fn is_bare_path_lookup(binary: &str, windows: bool) -> bool {
    !(binary.contains('/') || (windows && binary.contains('\\')))
}

/// A reason to refuse the call when the spec restricts or trims the
/// environment and a bare binary name would be looked up on a `PATH` the
/// child does not have. `None` when the call can go on.
pub fn missing_path_reason(
    binary: &str,
    spec: &AgentCallSpec,
    env: &[(OsString, OsString)],
    windows: bool,
) -> Option<String> {
    let touched = matches!(spec.inherit_env, Some(InheritEnv::Only(_)))
        || spec.unset_env.as_ref().is_some_and(|u| !u.is_empty());
    if !touched || !is_bare_path_lookup(binary, windows) {
        return None;
    }
    if env
        .iter()
        .any(|(k, _)| fold(k, windows) == OsStr::new("PATH"))
    {
        return None;
    }
    Some(format!(
        "spawn {binary}: the child environment has no PATH (the parent has none, or inheritEnv/unsetEnv dropped it). Add 'PATH' to inheritEnv, set it in env, or give the binary as a path"
    ))
}

/// Plan lines naming the environment policy of a spec. Names only, never
/// values.
pub fn env_policy_lines(spec: &AgentCallSpec) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(InheritEnv::Only(names)) = &spec.inherit_env {
        let mut names = names.clone();
        sort_utf16(&mut names);
        let joined = names.join(", ");
        let listed = if joined.is_empty() {
            "(nothing)"
        } else {
            &joined
        };
        lines.push(format!("inheritEnv: only {listed}"));
    }
    if let Some(unset) = spec.unset_env.as_ref().filter(|u| !u.is_empty()) {
        let mut names = unset.clone();
        sort_utf16(&mut names);
        lines.push(format!("unsetEnv: {}", names.join(", ")));
    }
    lines
}

/// `Array.prototype.sort()` on strings: by UTF-16 code units.
fn sort_utf16(names: &mut [String]) {
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}
