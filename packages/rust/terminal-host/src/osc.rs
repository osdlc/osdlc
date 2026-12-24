//! The OSC scan: a `vte` parser with a minimal `Perform` that turns the
//! sequences the host cares about into [`Event`]s.
//!
//! Understood: OSC 0 and 2 (title), OSC 7 (cwd as a `file://` URL), OSC 133 and
//! OSC 633 (`C` command started, `D;<exit>` command finished), OSC 633;E (the
//! command line) and OSC 633;P;Cwd=`<path>`. BEL outside a sequence is a bell.
//! The parser keeps state between calls, so a sequence split across reads parses.

use vte::{Parser, Perform};

/// Something the output stream announced.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Event {
    /// The window title (OSC 0 or 2).
    Title(String),
    /// The working directory (OSC 7 or OSC 633;P;Cwd=).
    Cwd(String),
    /// A command started (OSC 133;C or 633;C).
    CommandStarted,
    /// A command finished, with its exit code when the shell gave one (OSC 133;D or 633;D).
    CommandFinished(Option<i32>),
    /// The command line, from OSC 633;E.
    CommandLine(String),
    /// BEL outside an escape sequence.
    Bell,
}

/// Incremental scanner over the output stream.
pub struct OscScanner {
    parser: Parser,
}

impl Default for OscScanner {
    fn default() -> Self {
        Self::new()
    }
}

impl OscScanner {
    /// A scanner with no pending input.
    #[must_use]
    pub fn new() -> Self {
        Self {
            parser: Parser::new(),
        }
    }

    /// Feed bytes; returns the events they completed, in order.
    pub fn scan(&mut self, bytes: &[u8]) -> Vec<Event> {
        let mut sink = Collector::default();
        self.parser.advance(&mut sink, bytes);
        sink.events
    }
}

#[derive(Default)]
struct Collector {
    events: Vec<Event>,
}

// The other `Perform` methods keep their no-op defaults: only BEL and OSC matter.
impl Perform for Collector {
    fn execute(&mut self, byte: u8) {
        if byte == 0x07 {
            self.events.push(Event::Bell);
        }
    }

    fn osc_dispatch(&mut self, params: &[&[u8]], _bell_terminated: bool) {
        let Some(&code) = params.first() else { return };
        match code {
            b"0" | b"2" if params.len() > 1 => {
                self.events.push(Event::Title(rejoin(&params[1..])));
            }
            b"7" => {
                if let Some(path) = file_url_path(&rejoin(&params[1..])) {
                    self.events.push(Event::Cwd(path));
                }
            }
            b"133" | b"633" => self.shell_integration(code == b"633", params),
            _ => {}
        }
    }
}

impl Collector {
    fn shell_integration(&mut self, is_633: bool, params: &[&[u8]]) {
        let Some(&mark) = params.get(1) else { return };
        match mark {
            b"C" => self.events.push(Event::CommandStarted),
            b"D" => {
                let exit = params
                    .get(2)
                    .and_then(|p| std::str::from_utf8(p).ok())
                    .and_then(|s| s.parse().ok());
                self.events.push(Event::CommandFinished(exit));
            }
            b"E" if is_633 => {
                // TODO: past 13 `;` the line is cut short (see `rejoin`). Needs the
                // raw OSC payload and a decision on VS Code's `\x3b` escaping and
                // trailing nonce param.
                self.events.push(Event::CommandLine(rejoin(&params[2..])));
            }
            b"P" if is_633 => {
                if let Some(path) = rejoin(&params[2..]).strip_prefix("Cwd=") {
                    self.events.push(Event::Cwd(path.to_owned()));
                }
            }
            _ => {}
        }
    }
}

/// Rejoins text vte split at `;`, which a title, command line or path may hold.
/// vte keeps at most 16 params and drops the rest, so longer text is cut short.
fn rejoin(params: &[&[u8]]) -> String {
    let parts: Vec<_> = params.iter().map(|p| String::from_utf8_lossy(p)).collect();
    parts.join(";")
}

/// The path of a `file://host/path` URL, percent-decoded.
fn file_url_path(url: &str) -> Option<String> {
    let rest = url.strip_prefix("file://")?;
    let path = &rest[rest.find('/')?..];
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(v) = path.get(i + 1..i + 3).and_then(crate::frame::from_hex)
        {
            out.extend(v);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_and_bell() {
        let mut s = OscScanner::new();
        let ev = s.scan(b"\x1b]0;hello\x07\x07x");
        assert_eq!(ev, vec![Event::Title("hello".into()), Event::Bell]);
    }

    #[test]
    fn osc7_decodes_percent() {
        let mut s = OscScanner::new();
        let ev = s.scan(b"\x1b]7;file://mac.local/Users/a%20b/dir\x1b\\");
        assert_eq!(ev, vec![Event::Cwd("/Users/a b/dir".into())]);
    }

    #[test]
    fn osc7_keeps_what_is_not_an_escape() {
        let mut s = OscScanner::new();
        let ev = s.scan(b"\x1b]7;file://h/a;b/%+1%zz%\x07");
        assert_eq!(ev, vec![Event::Cwd("/a;b/%+1%zz%".into())]);
    }

    #[test]
    fn marks_133_and_633() {
        let mut s = OscScanner::new();
        let ev = s.scan(b"\x1b]133;C\x07\x1b]133;D;3\x07\x1b]633;D\x07");
        assert_eq!(
            ev,
            vec![
                Event::CommandStarted,
                Event::CommandFinished(Some(3)),
                Event::CommandFinished(None)
            ]
        );
        let ev = s.scan(b"\x1b]633;E;echo a;b\x07\x1b]633;P;Cwd=/tmp\x07");
        assert_eq!(
            ev,
            vec![
                Event::CommandLine("echo a;b".into()),
                Event::Cwd("/tmp".into())
            ]
        );
    }

    #[test]
    fn a_title_keeps_its_semicolons() {
        let mut s = OscScanner::new();
        let ev = s.scan(b"\x1b]2;make; make install\x07\x1b]0;vim a;b.txt\x07");
        assert_eq!(
            ev,
            vec![
                Event::Title("make; make install".into()),
                Event::Title("vim a;b.txt".into())
            ]
        );
    }

    #[test]
    fn a_633_cwd_keeps_its_semicolons() {
        let mut s = OscScanner::new();
        let ev = s.scan(b"\x1b]633;P;Cwd=/tmp/a;b\x07");
        assert_eq!(ev, vec![Event::Cwd("/tmp/a;b".into())]);
    }

    #[test]
    fn sequence_cut_across_reads() {
        let mut s = OscScanner::new();
        assert!(s.scan(b"\x1b]133;").is_empty());
        assert_eq!(s.scan(b"D;7\x07"), vec![Event::CommandFinished(Some(7))]);
    }

    #[test]
    fn unrelated_sequences_are_ignored() {
        let mut s = OscScanner::new();
        assert!(
            s.scan(b"\x1b[31mred\x1b[0m\x1b]8;;http://x\x07link")
                .is_empty()
        );
    }
}
