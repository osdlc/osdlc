//! Per-session counters behind `stats`.

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

use serde::{Deserialize, Serialize};

/// Live counters, atomic so reading or updating them needs no session lock.
#[derive(Debug, Default)]
pub(crate) struct Counters {
    pub bytes_in: AtomicU64,
    pub bytes_out: AtomicU64,
    pub frames: AtomicU64,
    pub frame_bytes: AtomicU64,
    pub coalesce_delay_ns: AtomicU64,
    pub coalesce_delay_max_ns: AtomicU64,
    pub coalesce_flushes: AtomicU64,
    pub pauses: AtomicU64,
    pub paused_ns: AtomicU64,
    pub parse_ns: AtomicU64,
    pub parsed_bytes: AtomicU64,
}

/// A point-in-time copy of a session's counters, with the derived means.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct Stats {
    /// Bytes read from the PTY.
    pub bytes_in: u64,
    /// Bytes written to the PTY.
    pub bytes_out: u64,
    /// Output frames delivered, summed over attachments.
    pub frames: u64,
    /// Payload bytes in those frames.
    pub frame_bytes: u64,
    /// Mean payload bytes per output frame.
    pub mean_frame_size: f64,
    /// How long the oldest pending byte waited for its flush, averaged per flush.
    pub mean_coalesce_delay_us: f64,
    /// The longest such wait, in microseconds.
    pub max_coalesce_delay_us: f64,
    /// Times reading paused for flow control.
    pub pauses: u64,
    /// Total time spent paused (including a pause still running).
    pub paused_ms: f64,
    /// Time the screen model and OSC scan spent per byte they saw.
    pub parse_ns_per_byte: f64,
}

impl Counters {
    pub fn snapshot(&self, running_pause: std::time::Duration) -> Stats {
        let frames = self.frames.load(Relaxed);
        let frame_bytes = self.frame_bytes.load(Relaxed);
        let flushes = self.coalesce_flushes.load(Relaxed);
        let parsed = self.parsed_bytes.load(Relaxed);
        let ratio = |num: u64, den: u64| {
            if den == 0 {
                0.0
            } else {
                num as f64 / den as f64
            }
        };
        Stats {
            bytes_in: self.bytes_in.load(Relaxed),
            bytes_out: self.bytes_out.load(Relaxed),
            frames,
            frame_bytes,
            mean_frame_size: ratio(frame_bytes, frames),
            mean_coalesce_delay_us: ratio(self.coalesce_delay_ns.load(Relaxed), flushes) / 1e3,
            max_coalesce_delay_us: self.coalesce_delay_max_ns.load(Relaxed) as f64 / 1e3,
            pauses: self.pauses.load(Relaxed),
            paused_ms: (self.paused_ns.load(Relaxed) as f64 + running_pause.as_nanos() as f64)
                / 1e6,
            parse_ns_per_byte: ratio(self.parse_ns.load(Relaxed), parsed),
        }
    }
}
