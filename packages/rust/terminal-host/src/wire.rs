//! The reply to an attach, shared by both adapters.
//!
//! `attach` has two parts: metadata and a snapshot that can be large, so the
//! snapshot travels as raw bytes beside the metadata rather than inside JSON.
//! The reply is one binary message:
//!
//! ```text
//! u32 BE header length | header: JSON `AttachReply` | snapshot bytes
//! ```
//!
//! The Tauri `attach` command returns it as its raw response; the WebSocket
//! sends it as its first message, before any frame.

use serde::{Deserialize, Serialize};

use crate::{AttachInfo, ExitInfo};

/// The JSON header of an attach reply: [`AttachInfo`] without the snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct AttachReply {
    /// The attachment's id.
    pub attachment_id: u64,
    /// The stream offset the snapshot covers up to.
    pub seq: u64,
    /// Columns.
    pub cols: u16,
    /// Rows.
    pub rows: u16,
    /// Set when the session ended before this attach.
    pub exit: Option<ExitInfo>,
}

/// The wire bytes of an attach reply.
#[must_use]
pub fn encode_attach_reply(info: &AttachInfo) -> Vec<u8> {
    let header = AttachReply {
        attachment_id: info.attachment.get(),
        seq: info.seq,
        cols: info.cols,
        rows: info.rows,
        exit: info.exit.clone(),
    };
    let json = serde_json::to_vec(&header).expect("an attach header always serializes");
    let mut out = Vec::with_capacity(4 + json.len() + info.snapshot.len());
    out.extend_from_slice(&(json.len() as u32).to_be_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(&info.snapshot);
    out
}

/// Splits an attach reply into its header and snapshot; `None` when it is
/// truncated or the header is not valid.
#[must_use]
pub fn decode_attach_reply(bytes: &[u8]) -> Option<(AttachReply, &[u8])> {
    let (len, rest) = bytes.split_first_chunk::<4>()?;
    let len = u32::from_be_bytes(*len) as usize;
    let (json, snapshot) = rest.split_at_checked(len)?;
    Some((serde_json::from_slice(json).ok()?, snapshot))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AttachmentId;

    #[test]
    fn a_reply_round_trips_with_its_snapshot_untouched() {
        let info = AttachInfo {
            attachment: AttachmentId::new(7),
            snapshot: vec![0x1b, b'c', 0, 255],
            seq: 42,
            cols: 80,
            rows: 24,
            exit: Some(ExitInfo {
                code: Some(1),
                signal: None,
            }),
        };
        let bytes = encode_attach_reply(&info);
        let (header, snapshot) = decode_attach_reply(&bytes).unwrap();
        assert_eq!(header.attachment_id, 7);
        assert_eq!(header.seq, 42);
        assert_eq!((header.cols, header.rows), (80, 24));
        assert_eq!(header.exit, info.exit);
        assert_eq!(snapshot, info.snapshot);
    }

    #[test]
    fn a_truncated_reply_is_refused() {
        assert!(decode_attach_reply(&[0, 0, 0]).is_none());
        assert!(decode_attach_reply(&[0, 0, 0, 9, b'{']).is_none());
    }
}
