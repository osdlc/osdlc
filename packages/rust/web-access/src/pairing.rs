//! Pairing by a one-time code: the open code, and the page a device types it
//! on.
//!
//! A code is short enough to type, so it could be guessed if tries were free.
//! They are not: a code lives [`LIFETIME`], works once, and is cancelled after
//! [`WRONG_CODES`] wrong ones from all addresses together. That leaves a guess
//! about one chance in 10^11.

use std::fmt;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::Response;
use serde::Serialize;

use crate::context::Grant;
use crate::token::{Token, TokenHash};

/// Where a device types its pairing code, on every address of a server that a
/// [`crate::SharingRuntime`] runs. The guard answers here itself, so the app's
/// router never sees this path.
///
/// **Experimental.**
pub const PAIR_PATH: &str = "/web-access/pair";

/// How long a code can be used.
pub(crate) const LIFETIME: Duration = Duration::from_secs(5 * 60);

/// Wrong codes, from any address, that cancel the open one.
pub(crate) const WRONG_CODES: u32 = 5;

/// Longest form body read, and how long a client may take to send it.
pub(crate) const MAX_FORM: usize = 2048;
pub(crate) const FORM_TIMEOUT: Duration = Duration::from_secs(10);

/// Digits and capitals without 0, 1, I, L and O, which are misread.
const ALPHABET: &[u8; 31] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LEN: usize = 8;

/// An open pairing code, for the settings page that shows it.
///
/// `Debug` hides the code.
///
/// **Experimental.**
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct PairingCode {
    /// The code to type, as `ABCD-EFGH`. Case, spaces and the dash do not
    /// matter when it is typed.
    pub code: String,
    /// What the paired device will be granted.
    pub grant: Grant,
    /// When the code stops working, in seconds since the Unix epoch.
    pub expires_at: u64,
    /// Where to type it: [`PAIR_PATH`] on each address another device can
    /// open. No URL holds the code, so one may be shown as a QR code.
    pub urls: Vec<String>,
}

impl fmt::Debug for PairingCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairingCode")
            .field("code", &"<redacted>")
            .field("grant", &self.grant)
            .field("expires_at", &self.expires_at)
            .field("urls", &self.urls)
            .finish()
    }
}

/// A fresh random code, as shown.
pub(crate) fn mint_code() -> io::Result<String> {
    // The largest multiple of the alphabet's length that a byte can hold:
    // a byte past it is drawn again, so every character is equally likely.
    const FAIR: u8 = (256 / ALPHABET.len() * ALPHABET.len()) as u8;
    let mut code = String::with_capacity(CODE_LEN + 1);
    let mut drawn = 0;
    while drawn < CODE_LEN {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
        for b in bytes.into_iter().filter(|b| *b < FAIR) {
            if drawn == CODE_LEN {
                break;
            }
            if drawn == CODE_LEN / 2 {
                code.push('-');
            }
            code.push(char::from(ALPHABET[usize::from(b) % ALPHABET.len()]));
            drawn += 1;
        }
    }
    Ok(code)
}

/// What is compared: `code` without spaces and dashes, in capitals, hashed so
/// the compare takes the same time whatever was typed.
fn code_hash(code: &str) -> TokenHash {
    let typed: String = code
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    TokenHash::of(typed.as_bytes())
}

struct Open {
    shown: PairingCode,
    hash: TokenHash,
    until: Instant,
    wrong: u32,
}

/// Why a typed code was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CodeError {
    /// It is not the open code, or no code is open.
    Wrong,
    /// It is the open code, but for an admin device on a `Host` where admin is
    /// not honoured. The code has crossed the network there, so it is cancelled.
    AdminNotPublic,
}

/// The one code that is open, if any.
#[derive(Default)]
pub(crate) struct PairingDesk(Mutex<Option<Open>>);

impl PairingDesk {
    fn lock(&self) -> MutexGuard<'_, Option<Open>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Open `shown`, in place of a code opened before.
    pub(crate) fn open(&self, shown: PairingCode, now: Instant) {
        *self.lock() = Some(Open {
            hash: code_hash(&shown.code),
            shown,
            until: now + LIFETIME,
            wrong: 0,
        });
    }

    pub(crate) fn close(&self) {
        *self.lock() = None;
    }

    /// Cancel the code if it is for an admin device.
    pub(crate) fn close_admin(&self) {
        let mut open = self.lock();
        if open.as_ref().is_some_and(|o| o.shown.grant == Grant::Admin) {
            *open = None;
        }
    }

    /// The code that can be typed at `now`.
    pub(crate) fn current(&self, now: Instant) -> Option<PairingCode> {
        self.lock()
            .as_ref()
            .filter(|o| now < o.until)
            .map(|o| o.shown.clone())
    }

    /// Use up the code `typed`; the grant it gives. `admin_here` is whether an
    /// admin grant is honoured on this request's `Host`.
    pub(crate) fn redeem(
        &self,
        typed: &str,
        admin_here: bool,
        now: Instant,
    ) -> Result<Grant, CodeError> {
        let typed = code_hash(typed);
        let mut open = self.lock();
        if open.as_ref().is_some_and(|o| now >= o.until) {
            *open = None;
        }
        let Some(o) = open.as_mut() else {
            return Err(CodeError::Wrong);
        };
        if o.hash != typed {
            o.wrong += 1;
            if o.wrong >= WRONG_CODES {
                *open = None;
            }
            return Err(CodeError::Wrong);
        }
        let grant = o.shown.grant;
        *open = None;
        if grant == Grant::Admin && !admin_here {
            return Err(CodeError::AdminNotPublic);
        }
        Ok(grant)
    }
}

/// Pairs a device of this name with this grant and returns its token. `None`
/// when it could not, for example because sharing or admin was just turned off.
pub(crate) type PairDevice =
    Arc<dyn Fn(String, Grant) -> Pin<Box<dyn Future<Output = Option<Token>> + Send>> + Send + Sync>;

/// What the guard needs to pair devices.
#[derive(Clone)]
pub(crate) struct Pairing {
    pub(crate) desk: Arc<PairingDesk>,
    pub(crate) pair: PairDevice,
}

/// The fields of the page's form. A missing one is empty.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Form {
    pub(crate) code: String,
    pub(crate) name: String,
}

pub(crate) fn parse_form(body: &[u8]) -> Form {
    let mut form = Form::default();
    for (key, value) in form_urlencoded::parse(body) {
        match key.as_ref() {
            "code" => form.code = value.into_owned(),
            "name" => form.name = value.into_owned(),
            _ => {}
        }
    }
    form
}

/// The page with `message` above the form. Nothing from the request is in it.
///
/// Its `meta` referrer policy stands in for the guard's `no-referrer` header.
/// Under that one a browser sends the form with `Origin: null`, which the guard
/// refuses. Its link to `/` is for a paired device that came from another site,
/// such as a chat: the browser holds the `SameSite=Strict` cookie back on that
/// first request, and sends it with the next.
pub(crate) fn page(status: StatusCode, message: &'static str) -> Response {
    let body = format!(
        r#"<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Pair this device</title>
<style>
:root {{ color-scheme: light dark; }}
body {{ font: 1rem/1.5 system-ui, sans-serif; max-width: 22rem; margin: 15vh auto 0; padding: 0 1rem; }}
h1 {{ font-size: 1.25rem; }}
label {{ display: block; margin: 1rem 0 .25rem; }}
input, button {{ box-sizing: border-box; width: 100%; padding: .6rem; font: inherit; }}
#code {{ font-family: ui-monospace, monospace; font-size: 1.5rem; letter-spacing: .1em; text-align: center; text-transform: uppercase; }}
button {{ margin-top: 1.5rem; }}
</style>
<h1>Pair this device</h1>
<p role="status">{message}</p>
<form method="post" action="{PAIR_PATH}">
<label for="code">Pairing code</label>
<input id="code" name="code" required autofocus autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16">
<label for="name">Name for this device</label>
<input id="name" name="name" autocomplete="off" maxlength="64" placeholder="iPad">
<button>Pair</button>
</form>
<p>Paired already? <a href="/">Open the app</a></p>
</html>
"#
    );
    let mut res = Response::new(Body::from(body));
    *res.status_mut() = status;
    let headers = res.headers_mut();
    for (name, value) in [
        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
        (header::CACHE_CONTROL, "no-store"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ),
        (header::X_FRAME_OPTIONS, "DENY"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(code: &str, grant: Grant) -> PairingCode {
        PairingCode {
            code: code.to_owned(),
            grant,
            expires_at: 0,
            urls: Vec::new(),
        }
    }

    #[test]
    fn a_minted_code_is_grouped_and_has_no_look_alikes() {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..200 {
            let code = mint_code().unwrap();
            let (a, b) = code.split_once('-').unwrap();
            assert!(a.len() == 4 && b.len() == 4, "{code}");
            assert!(a.bytes().chain(b.bytes()).all(|c| ALPHABET.contains(&c)));
            seen.insert(code);
        }
        assert_eq!(seen.len(), 200);
    }

    #[test]
    fn a_code_works_once_however_it_is_typed() {
        let now = Instant::now();
        for typed in ["ABCD-2345", "abcd2345", " ab cd-23 45 "] {
            let desk = PairingDesk::default();
            desk.open(shown("ABCD-2345", Grant::Full), now);
            assert_eq!(desk.redeem(typed, true, now), Ok(Grant::Full), "{typed}");
            assert!(desk.current(now).is_none());
            assert_eq!(desk.redeem(typed, true, now), Err(CodeError::Wrong));
        }
    }

    #[test]
    fn a_code_ends_after_its_lifetime() {
        let now = Instant::now();
        let desk = PairingDesk::default();
        desk.open(shown("ABCD-2345", Grant::Full), now);
        let last = now + LIFETIME - Duration::from_millis(1);
        assert!(desk.current(last).is_some());
        assert!(desk.current(now + LIFETIME).is_none());
        let late = desk.redeem("ABCD-2345", true, now + LIFETIME);
        assert_eq!(late, Err(CodeError::Wrong));
    }

    #[test]
    fn wrong_codes_cancel_the_open_one_and_a_new_one_starts_over() {
        let now = Instant::now();
        let desk = PairingDesk::default();
        for round in 0..2 {
            desk.open(shown("ABCD-2345", Grant::Full), now);
            for _ in 1..WRONG_CODES {
                assert_eq!(desk.redeem("WRNG", true, now), Err(CodeError::Wrong));
                assert!(desk.current(now).is_some(), "{round}");
            }
            assert_eq!(desk.redeem("WRNG", true, now), Err(CodeError::Wrong));
            assert!(desk.current(now).is_none(), "{round}");
        }
        assert_eq!(desk.redeem("ABCD-2345", true, now), Err(CodeError::Wrong));
    }

    #[test]
    fn an_admin_code_is_cancelled_where_admin_is_not_honoured() {
        let now = Instant::now();
        let desk = PairingDesk::default();
        desk.open(shown("ABCD-2345", Grant::Admin), now);
        let here = desk.redeem("ABCD-2345", false, now);
        assert_eq!(here, Err(CodeError::AdminNotPublic));
        assert!(desk.current(now).is_none());
        // A full code is honoured on every allowed `Host`.
        desk.open(shown("ABCD-2345", Grant::Full), now);
        assert_eq!(desk.redeem("ABCD-2345", false, now), Ok(Grant::Full));
    }

    #[test]
    fn close_admin_leaves_another_grants_code() {
        let now = Instant::now();
        let desk = PairingDesk::default();
        desk.open(shown("ABCD-2345", Grant::Full), now);
        desk.close_admin();
        assert!(desk.current(now).is_some());
        desk.open(shown("ABCD-2345", Grant::Admin), now);
        desk.close_admin();
        assert!(desk.current(now).is_none());
    }

    #[test]
    fn the_form_is_decoded_and_the_last_value_wins() {
        let form = parse_form(b"code=ab%20cd&name=J%C3%BCrgen%27s+iPad&x=1&code=EFGH");
        assert_eq!(form.code, "EFGH");
        assert_eq!(form.name, "Jürgen's iPad");
        assert_eq!(parse_form(b""), Form::default());
    }

    #[test]
    fn debug_hides_the_code() {
        let printed = format!("{:?}", shown("ABCD-2345", Grant::Full));
        assert!(!printed.contains("ABCD"), "{printed}");
    }
}
