//! Secret redaction, shared by every reader that returns MCP servers.
//!
//! MCP `env` and header values, and the user part and query values of a URL,
//! read [`REDACTED`] unless a caller asks for the values. Credential files
//! are never read for their values; see the providers.

use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_json::Value;

/// The text that replaces a secret value.
pub const REDACTED: &str = "<redacted>";

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("a constant pattern compiles"))
}

/// Redact the secret parts of every URL in `url`: the whole user part
/// (`user:password@` or a token used as the username, `token@`), and the value
/// of every query parameter. The user part ends at the last `@` before the
/// first `/`, `?`, `#` or space, so an `@` in a password does not end it. Works
/// on the text, so a URL with a `${VAR}` template is covered too.
pub fn redact_url(url: &str) -> String {
    static USER: OnceLock<Regex> = OnceLock::new();
    static QUERY: OnceLock<Regex> = OnceLock::new();
    let user = re(&USER, r"(//)[^/\s?#]+@");
    let query = re(&QUERY, r"([?&][^=&#\s]+=)[^&#\s]*");
    let users = user.replace_all(url, format!("${{1}}{REDACTED}@"));
    query
        .replace_all(&users, format!("${{1}}{REDACTED}"))
        .into_owned()
}

/// The string entries of an object, in file order, each value replaced with
/// [`REDACTED`] when `redact` is set. Empty for anything but an object.
pub fn string_record(value: Option<&Value>, redact: bool) -> IndexMap<String, String> {
    let Some(Value::Object(obj)) = value else {
        return IndexMap::new();
    };
    obj.iter()
        .filter_map(|(k, v)| {
            let v = v.as_str()?;
            Some((k.clone(), if redact { REDACTED.into() } else { v.into() }))
        })
        .collect()
}

/// Redact the arguments of an MCP command that look like secrets:
///   - every URL (`scheme://…`) through [`redact_url`];
///   - the value of a `--flag` whose name contains `token`, `secret`, `key`,
///     `password` or `auth` (ignoring case), in both the `--flag value` and
///     `--flag=value` forms. A next argument that starts with `--` is another
///     flag, not the value, and is kept;
///   - the value of a `KEY=value` argument whose `KEY` contains `token`,
///     `secret`, `key` or `password`, ignoring case. `KEY` is all the text
///     before the first `=`, so `X-Api-Key=x` and `-token=x` count; text with a
///     space or `://` in it is no `KEY`;
///   - the value of an `Authorization:` header argument, also when it is
///     written onto its `-H` flag, and the token of a
///     `Bearer <token>` argument.
///
/// Every other argument is returned as written.
pub fn redact_args<S: AsRef<str>>(args: &[S]) -> Vec<String> {
    static SECRET_FLAG: OnceLock<Regex> = OnceLock::new();
    static AUTH_HEADER: OnceLock<Regex> = OnceLock::new();
    static BEARER: OnceLock<Regex> = OnceLock::new();
    static ASSIGNMENT: OnceLock<Regex> = OnceLock::new();
    static KEY_NAME: OnceLock<Regex> = OnceLock::new();
    static NOT_A_KEY: OnceLock<Regex> = OnceLock::new();
    let secret_flag = re(
        &SECRET_FLAG,
        r"(?i)^--[^=\s]*(token|secret|key|password|auth)",
    );
    // JavaScript's `\b` is ASCII, so these spell it out. `(?s)` lets a value
    // hold a line break.
    let auth_header = re(
        &AUTH_HEADER,
        r"(?is)^((?:-H|.*?(?-u:\b))authorization\s*:\s*).+$",
    );
    let bearer = re(&BEARER, r"(?is)^(bearer\s+).+$");
    // The key is all the text before the first `=`, without a space.
    let assignment = re(&ASSIGNMENT, r"^([^\s=]+)=");
    let key_name = re(&KEY_NAME, r"(?i)token|secret|key|password");
    // The start of a URL or of a header, whose own rule applies.
    let not_a_key = re(&NOT_A_KEY, r"(?i)://|(?:^-H|(?-u:\b))authorization:");

    let mut out = Vec::with_capacity(args.len());
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_ref();
        let eq = arg.find('=');
        let flag = eq.map_or(arg, |e| &arg[..e]);
        if secret_flag.is_match(flag) {
            if let Some(e) = eq {
                out.push(format!("{}={REDACTED}", &arg[..e]));
            } else {
                out.push(arg.to_owned());
                if i + 1 < args.len() && !args[i + 1].as_ref().starts_with("--") {
                    out.push(REDACTED.to_owned());
                    i += 1;
                }
            }
            i += 1;
            continue;
        }
        if let Some(m) = assignment.captures(arg)
            && key_name.is_match(&m[1])
            && !not_a_key.is_match(&m[1])
        {
            out.push(format!("{}={REDACTED}", redact_url(&m[1])));
            i += 1;
            continue;
        }
        if let Some(m) = auth_header.captures(arg).or_else(|| bearer.captures(arg)) {
            out.push(format!("{}{REDACTED}", redact_url(&m[1])));
            i += 1;
            continue;
        }
        out.push(if arg.contains("://") {
            redact_url(arg)
        } else {
            arg.to_owned()
        });
        i += 1;
    }
    out
}
