//! The binary frame codec shared by every transport.
//!
//! A frame is one type byte, a big-endian `u64` `seq` and a payload; the
//! transport (a Tauri `Raw` body or one WebSocket message) supplies the length.
//! Golden vectors, shared with the TypeScript client, are in
//! `tests/fixtures/frames.json`.
//!
//! A server frame's `seq` is a session output offset: an `Output` frame's is
//! that of its first byte, any other's where it was observed. Client frames
//! carry 0.

use serde::{Deserialize, Serialize};

/// Bytes before the payload: the type byte and the `u64` `seq`.
pub const HEADER_LEN: usize = 9;

/// Type bytes. Server frames are `0x01..=0x0f`, client frames `0x10..=0x1f`.
pub mod kind {
    /// Server: bytes the shell wrote.
    pub const OUTPUT: u8 = 0x01;
    /// Server: the child exited.
    pub const EXIT: u8 = 0x02;
    /// Server: the PTY's size changed.
    pub const RESIZED: u8 = 0x03;
    /// Server: the window title changed (OSC 0, 2).
    pub const TITLE: u8 = 0x04;
    /// Server: the working directory changed (OSC 7, 633;P;Cwd=).
    pub const CWD: u8 = 0x05;
    /// Server: a command started (OSC 133;C, 633;C).
    pub const COMMAND_STARTED: u8 = 0x06;
    /// Server: a command finished (OSC 133;D, 633;D).
    pub const COMMAND_FINISHED: u8 = 0x07;
    /// Server: BEL in the output.
    pub const BELL: u8 = 0x08;
    /// Client: bytes for the shell's stdin.
    pub const INPUT: u8 = 0x10;
    /// Client: the attachment's size.
    pub const RESIZE: u8 = 0x11;
    /// Client: bytes processed since the last ack.
    pub const ACK: u8 = 0x12;
}

/// One frame: a stream position and what happened there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Frame {
    /// The stream offset; see the module docs.
    pub seq: u64,
    /// What happened at `seq`.
    pub body: Body,
}

/// The payload of a frame. Serialised with a `type` tag for the golden file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
#[non_exhaustive]
pub enum Body {
    /// Bytes the shell wrote. Payload: the raw bytes.
    Output {
        /// The raw output bytes.
        #[serde(with = "hex_bytes")]
        data: Vec<u8>,
    },
    /// The child exited. Payload: flags (`1` has code, `2` has signal), `i32`
    /// code (0 when absent), then the signal name as UTF-8 (empty when absent).
    Exit {
        /// The exit code, when the child exited rather than died of a signal.
        code: Option<i32>,
        /// The signal's name, when a signal ended the child.
        signal: Option<String>,
    },
    /// The PTY's size, set by its owning attachment. Payload: `u16` cols, `u16` rows.
    Resized {
        /// Columns.
        cols: u16,
        /// Rows.
        rows: u16,
    },
    /// OSC 0 or 2. Payload: UTF-8.
    Title {
        /// The new title.
        title: String,
    },
    /// OSC 7 or OSC 633;P;Cwd=. Payload: UTF-8 path.
    Cwd {
        /// The new working directory.
        path: String,
    },
    /// OSC 133;C or 633;C. No payload.
    CommandStarted,
    /// OSC 133;D or 633;D. Payload: flags (`1` has exit), `i32` exit (0 when absent).
    CommandFinished {
        /// The command's exit code, when the shell reported one.
        exit: Option<i32>,
    },
    /// BEL in the output. No payload.
    Bell,
    /// Client to host: bytes for the shell's stdin. Payload: the raw bytes.
    Input {
        /// The raw input bytes.
        #[serde(with = "hex_bytes")]
        data: Vec<u8>,
    },
    /// Client to host: the attachment's size. Payload: `u16` cols, `u16` rows.
    Resize {
        /// Columns.
        cols: u16,
        /// Rows.
        rows: u16,
    },
    /// Client to host: bytes processed since the last ack. Payload: `u64`.
    Ack {
        /// The count of bytes processed.
        bytes: u64,
    },
}

/// A frame that does not decode.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum FrameError {
    /// Fewer bytes than the header; carries the length received.
    #[error("frame is {0} bytes; the header alone is {HEADER_LEN}")]
    Short(usize),
    /// A type byte no frame uses.
    #[error("unknown frame type {0:#04x}")]
    UnknownType(u8),
    /// A payload of the wrong length for its type.
    #[error("frame type {kind:#04x} payload is {got} bytes, expected {want}")]
    PayloadLen {
        /// The frame's type byte.
        kind: u8,
        /// The payload length received.
        got: usize,
        /// The payload length the type needs.
        want: usize,
    },
    /// A text payload that is not UTF-8.
    #[error("frame type {0:#04x} payload is not UTF-8")]
    NotUtf8(u8),
}

impl Frame {
    /// A frame at stream offset `seq`.
    pub fn new(seq: u64, body: Body) -> Self {
        Self { seq, body }
    }

    /// The wire bytes.
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(HEADER_LEN + self.payload_hint());
        out.push(self.body.kind());
        out.extend_from_slice(&self.seq.to_be_bytes());
        match &self.body {
            Body::Output { data } | Body::Input { data } => out.extend_from_slice(data),
            Body::Exit { code, signal } => {
                let flags = u8::from(code.is_some()) | (u8::from(signal.is_some()) << 1);
                out.push(flags);
                out.extend_from_slice(&code.unwrap_or(0).to_be_bytes());
                if let Some(s) = signal {
                    out.extend_from_slice(s.as_bytes());
                }
            }
            Body::Resized { cols, rows } | Body::Resize { cols, rows } => {
                out.extend_from_slice(&cols.to_be_bytes());
                out.extend_from_slice(&rows.to_be_bytes());
            }
            Body::Title { title } => out.extend_from_slice(title.as_bytes()),
            Body::Cwd { path } => out.extend_from_slice(path.as_bytes()),
            Body::CommandStarted | Body::Bell => {}
            Body::CommandFinished { exit } => {
                out.push(u8::from(exit.is_some()));
                out.extend_from_slice(&exit.unwrap_or(0).to_be_bytes());
            }
            Body::Ack { bytes } => out.extend_from_slice(&bytes.to_be_bytes()),
        }
        out
    }

    fn payload_hint(&self) -> usize {
        match &self.body {
            Body::Output { data } | Body::Input { data } => data.len(),
            _ => 16,
        }
    }

    /// Parse one frame.
    ///
    /// # Errors
    ///
    /// [`FrameError`] when `bytes` is not a well-formed frame.
    pub fn decode(bytes: &[u8]) -> Result<Self, FrameError> {
        if bytes.len() < HEADER_LEN {
            return Err(FrameError::Short(bytes.len()));
        }
        let kind = bytes[0];
        let seq = u64::from_be_bytes(bytes[1..9].try_into().expect("8 bytes"));
        let p = &bytes[HEADER_LEN..];
        let exact = |want: usize| {
            if p.len() == want {
                Ok(())
            } else {
                Err(FrameError::PayloadLen {
                    kind,
                    got: p.len(),
                    want,
                })
            }
        };
        let text = || {
            std::str::from_utf8(p)
                .map(str::to_owned)
                .map_err(|_| FrameError::NotUtf8(kind))
        };
        let body = match kind {
            kind::OUTPUT => Body::Output { data: p.to_vec() },
            kind::INPUT => Body::Input { data: p.to_vec() },
            kind::EXIT => {
                if p.len() < 5 {
                    return Err(FrameError::PayloadLen {
                        kind,
                        got: p.len(),
                        want: 5,
                    });
                }
                let code = i32::from_be_bytes(p[1..5].try_into().expect("4 bytes"));
                let signal = std::str::from_utf8(&p[5..])
                    .map_err(|_| FrameError::NotUtf8(kind))?
                    .to_owned();
                Body::Exit {
                    code: (p[0] & 1 != 0).then_some(code),
                    signal: (p[0] & 2 != 0).then_some(signal),
                }
            }
            kind::RESIZED | kind::RESIZE => {
                exact(4)?;
                let cols = u16::from_be_bytes([p[0], p[1]]);
                let rows = u16::from_be_bytes([p[2], p[3]]);
                if kind == kind::RESIZED {
                    Body::Resized { cols, rows }
                } else {
                    Body::Resize { cols, rows }
                }
            }
            kind::TITLE => Body::Title { title: text()? },
            kind::CWD => Body::Cwd { path: text()? },
            kind::COMMAND_STARTED => {
                exact(0)?;
                Body::CommandStarted
            }
            kind::BELL => {
                exact(0)?;
                Body::Bell
            }
            kind::COMMAND_FINISHED => {
                exact(5)?;
                let exit = i32::from_be_bytes(p[1..5].try_into().expect("4 bytes"));
                Body::CommandFinished {
                    exit: (p[0] & 1 != 0).then_some(exit),
                }
            }
            kind::ACK => {
                exact(8)?;
                Body::Ack {
                    bytes: u64::from_be_bytes(p[..8].try_into().expect("8 bytes")),
                }
            }
            other => return Err(FrameError::UnknownType(other)),
        };
        Ok(Self { seq, body })
    }
}

impl Body {
    /// The type byte, one of [`kind`]'s constants.
    #[must_use]
    pub fn kind(&self) -> u8 {
        match self {
            Body::Output { .. } => kind::OUTPUT,
            Body::Exit { .. } => kind::EXIT,
            Body::Resized { .. } => kind::RESIZED,
            Body::Title { .. } => kind::TITLE,
            Body::Cwd { .. } => kind::CWD,
            Body::CommandStarted => kind::COMMAND_STARTED,
            Body::CommandFinished { .. } => kind::COMMAND_FINISHED,
            Body::Bell => kind::BELL,
            Body::Input { .. } => kind::INPUT,
            Body::Resize { .. } => kind::RESIZE,
            Body::Ack { .. } => kind::ACK,
        }
    }
}

/// Lower-case hex, for the golden file's byte fields.
#[doc(hidden)]
pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The inverse of [`to_hex`]; `None` on odd length or a non-hex digit.
#[doc(hidden)]
pub fn from_hex(s: &str) -> Option<Vec<u8>> {
    // `from_str_radix` would take a sign.
    if !s.len().is_multiple_of(2) || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

mod hex_bytes {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&super::to_hex(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let s = String::deserialize(d)?;
        super::from_hex(&s).ok_or_else(|| serde::de::Error::custom("not hex"))
    }
}
