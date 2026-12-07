//! The clock, read once here so every module stamps instants the same way.

/// Milliseconds since the Unix epoch, now.
pub(crate) fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

/// Now, as `new Date().toISOString()` writes it.
pub(crate) fn now_iso() -> String {
    crate::js::iso_ms(now_ms()).unwrap_or_default()
}
