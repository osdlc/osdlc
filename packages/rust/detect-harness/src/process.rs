//! [`harness_of_command`]: which harness a running process is, from its
//! command line; and [`process_record_path`], the file a harness keeps about
//! one. The signs are the location table's `process`
//! ([`crate::ProcessSigns`]): the name the process runs under, a marker for a
//! name another program could carry, and the first arguments of helper
//! processes that share the name.
//!
//! It answers for the process itself, not for what started it: a shell that
//! runs a harness is not that harness. A harness started through an
//! interpreter that keeps its own name (`node /path/to/cli.js`) is not
//! recognised.
//!
//! Pure: neither function reads a file.
//!
//! **Experimental**: the signs and the file were seen on macOS only.

use crate::harnesses::{BUILTIN_HARNESSES, BuiltinHarness};
use crate::locations::{LocationContext, locations, resolve_template};

/// The last part of a path written with `/` or `\`, without a Windows `.exe`
/// or `.cmd`.
fn command_name(first: &str) -> &str {
    let name = first.rsplit(['/', '\\']).next().unwrap_or(first);
    for ext in [".exe", ".cmd"] {
        let cut = name.len().saturating_sub(ext.len());
        if name.len() > ext.len()
            && name.is_char_boundary(cut)
            && name[cut..].eq_ignore_ascii_case(ext)
        {
            return &name[..cut];
        }
    }
    name
}

/// The harness whose session the process with this command line is, or
/// `None`. `argv[0]` is the program as the process table shows it, with or
/// without its folder. A helper process that carries a harness's name, such
/// as `codex app-server`, is `None`.
///
/// ```
/// use detect_harness::{BuiltinHarness, harness_of_command};
///
/// let id = "0b5f6c1e-2f1a-4c3b-9d7e-8a6b5c4d3e2f";
/// assert_eq!(
///     harness_of_command(&["/home/me/.local/bin/claude", "--resume", id]),
///     Some(BuiltinHarness::Claude),
/// );
/// assert_eq!(harness_of_command(&["codex", "app-server", "--listen", "unix://"]), None);
/// ```
///
/// **Experimental**: the signs were seen on macOS only.
pub fn harness_of_command<S: AsRef<str>>(argv: &[S]) -> Option<BuiltinHarness> {
    let first = argv.first()?.as_ref();
    if first.is_empty() {
        return None;
    }
    let name = command_name(first);
    let second = argv.get(1).map(AsRef::as_ref);
    BUILTIN_HARNESSES.into_iter().find(|harness| {
        let Some(signs) = locations(*harness).process.as_ref() else {
            return false;
        };
        if !signs.names.iter().any(|n| n == name) {
            return false;
        }
        if let Some(marker) = signs.marker.as_deref()
            && !argv.iter().any(|arg| arg.as_ref().contains(marker))
        {
            return false;
        }
        if let (Some(helpers), Some(second)) = (signs.helper_args.as_ref(), second)
            && helpers.iter().any(|h| h == second)
        {
            return false;
        }
        true
    })
}

/// The file `harness` keeps for the running process `pid`, or `None` when it
/// keeps none or the path rests on an unknown home. `ctx` is the process's
/// own home and environment where they are known: the harness's config
/// folder can be moved by a variable (`CLAUDE_CONFIG_DIR`). The file holds
/// JSON; its keys are named by the location table's `process_record`. This
/// crate does not read it.
///
/// **Experimental**: the file was seen on macOS only, and Claude Code does not
/// document it.
pub fn process_record_path(
    harness: BuiltinHarness,
    pid: u32,
    ctx: &LocationContext,
) -> Option<String> {
    let record = locations(harness).process_record.as_ref()?;
    let template = record.path.replacen("{pid}", &pid.to_string(), 1);
    // The built-in table's templates always resolve, so an error cannot happen.
    resolve_template(Some(harness), &template, ctx)
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_knowledge::{LookupQuery, fact, slug_for};
    use serde_json::Value;

    fn strings(v: Option<&Value>) -> Option<Vec<String>> {
        v.and_then(Value::as_array).map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
    }

    #[test]
    fn command_names_drop_the_folder_and_a_windows_suffix() {
        assert_eq!(command_name("/usr/bin/claude"), "claude");
        assert_eq!(command_name("C:\\bin\\claude.EXE"), "claude");
        assert_eq!(command_name("pi.cmd"), "pi");
        assert_eq!(command_name(".exe"), ".exe");
    }

    #[test]
    fn the_process_signs_and_record_are_the_stated_ones() {
        for harness in BUILTIN_HARNESSES {
            let slug = slug_for(harness.as_str()).expect("a slug");
            let loc = locations(harness);
            let signs = fact(slug, "cli/process", &LookupQuery::default()).expect("a lookup");
            match signs {
                None => assert!(loc.process.is_none(), "{harness}: process"),
                Some(f) => {
                    let p = loc.process.as_ref().expect("process signs");
                    assert_eq!(Some(p.names.clone()), strings(f.get("names")), "{harness}");
                    assert_eq!(
                        p.marker.as_deref(),
                        f.get("marker").and_then(Value::as_str),
                        "{harness}"
                    );
                    assert_eq!(p.helper_args, strings(f.get("helper_args")), "{harness}");
                }
            }
            let record = fact(slug, "cli/process-record", &LookupQuery::default())
                .expect("a lookup")
                .filter(|f| f.get("supported") == Some(&Value::Bool(true)));
            match record {
                None => assert!(loc.process_record.is_none(), "{harness}: record"),
                Some(f) => {
                    let r = loc.process_record.as_ref().expect("a process record");
                    let config = match &loc.bases["config"].default {
                        crate::BaseDefault::Template(t) => t.clone(),
                        crate::BaseDefault::PerPlatform(_) => String::new(),
                    };
                    assert_eq!(
                        Some(r.path.replace("{config}", &config).as_str()),
                        f.get("path").and_then(Value::as_str)
                    );
                    assert_eq!(
                        Some(r.id_field.as_str()),
                        f.get("id_field").and_then(Value::as_str)
                    );
                    let fields = strings(f.get("fields")).unwrap_or_default();
                    assert!(fields.contains(&r.pid_field) && fields.contains(&r.started_field));
                }
            }
        }
    }
}
