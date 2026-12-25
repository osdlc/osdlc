//! File handling for a log: the append-only JSONL writer every stream uses,
//! and a reader that skips damaged lines. Nothing is redacted here. A caller
//! that stores content redacts it before calling [`append_jsonl`], or uses
//! [`append_redacted_jsonl`](crate::redact::append_redacted_jsonl).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::js;

/// How [`append_jsonl`] treats a line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct AppendOptions {
    /// `fsync` before closing (default `true`). Keep it for a record that
    /// must survive an OS crash (a session's lifecycle events). Pass `false`
    /// for frequent lines that are only a trace (a hook's activity). If the
    /// process dies, the whole line is still in the page cache. Only a power
    /// loss can lose the last few lines, and the log tolerates that.
    pub sync: bool,
}

impl Default for AppendOptions {
    fn default() -> Self {
        Self { sync: true }
    }
}

impl AppendOptions {
    /// These options with `sync` set.
    #[must_use]
    pub fn sync(mut self, sync: bool) -> Self {
        self.sync = sync;
        self
    }
}

/// A line could not be appended.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum JsonlError {
    /// The value could not be serialised.
    #[error("the line could not be serialised: {0}")]
    Serialize(#[from] serde_json::Error),
    /// The directory or file could not be created, read or written.
    #[error("appending to {} failed: {source}", path.display())]
    Io {
        /// The log.
        path: PathBuf,
        /// The file system's error.
        source: io::Error,
    },
}

/// Appends `value` to `path` as one JSON line, written as `JSON.stringify`
/// writes it. The line goes out in a single write on an append-mode handle
/// (synced unless `options.sync` is off), so a crash leaves either the whole
/// line or a torn tail that [`parse_jsonl`] drops. A file whose last byte is
/// not a newline (a torn line from an earlier crash) gets one first, so this
/// line is not joined to the fragment. Creates the directory chain. A new
/// file is created with mode 0600 on Unix.
///
/// Concurrent appenders are safe only while each line is written in one
/// write. Writers keep lines small by convention; nothing here enforces a
/// length.
///
/// # Errors
///
/// [`JsonlError::Serialize`] when `value` cannot be serialised, and
/// [`JsonlError::Io`] when the directory or file cannot be created or written.
pub fn append_jsonl<T: Serialize + ?Sized>(
    path: &Path,
    value: &T,
    options: AppendOptions,
) -> Result<(), JsonlError> {
    let line = js::to_json(value)?;
    let io_err = |source| JsonlError::Io {
        path: path.to_path_buf(),
        source,
    };
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(io_err)?;
    }
    let mut file = open_append(path).map_err(io_err)?;
    let mut bytes = Vec::with_capacity(line.len() + 2);
    // A crash can leave a torn last line. Start on a new line so this one is
    // not joined to the fragment; the reader then drops the fragment.
    if !ends_with_newline(&mut file).map_err(io_err)? {
        bytes.push(b'\n');
    }
    bytes.extend_from_slice(line.as_bytes());
    bytes.push(b'\n');
    // One write in practice; write_all handles a short write so a line is never split.
    file.write_all(&bytes).map_err(io_err)?;
    if options.sync {
        file.sync_all().map_err(io_err)?;
    }
    Ok(())
}

fn open_append(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    // Read too, so the last byte can be read through the handle the append uses.
    opts.read(true).append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Owner-only on creation, whatever the umask: lines can carry
        // (redacted) prompts and paths.
        opts.mode(0o600);
    }
    opts.open(path)
}

fn ends_with_newline(file: &mut File) -> io::Result<bool> {
    let size = file.metadata()?.len();
    if size == 0 {
        return Ok(true);
    }
    file.seek(SeekFrom::Start(size - 1))?;
    let mut last = [0u8; 1];
    file.read_exact(&mut last)?;
    Ok(last[0] == b'\n')
}

/// The JSON values in `text`, one per line, in order. A final line with no
/// newline is a torn write and is dropped. A complete line that is not JSON
/// is skipped.
pub fn parse_jsonl(text: &str) -> Vec<Value> {
    parse_jsonl_lines(text)
        .0
        .into_iter()
        .map(|(v, _)| v)
        .collect()
}

/// [`parse_jsonl`] with each value's 0-based line number in the text, and the
/// number of complete lines `text` holds. Blank and unparsable lines are
/// counted, so a line's number does not depend on which other lines parsed.
fn parse_jsonl_lines(text: &str) -> (Vec<(Value, usize)>, usize) {
    let mut lines: Vec<&str> = text.split('\n').collect();
    // The text after the last newline: empty, or a torn line.
    lines.pop();
    let values = lines
        .iter()
        .enumerate()
        .filter(|(_, raw)| !raw.is_empty())
        .filter_map(|(line, raw)| serde_json::from_str(raw).ok().map(|v| (v, line)))
        .collect();
    (values, lines.len())
}

/// [`parse_jsonl`] over a file. Empty when it does not exist (or is removed
/// during the read). Bytes that are not UTF-8 read as U+FFFD, as Node reads
/// them.
///
/// # Errors
///
/// The file system's error for any failure other than a missing file.
pub fn read_jsonl(path: &Path) -> io::Result<Vec<Value>> {
    match fs::read(path) {
        Ok(bytes) => Ok(parse_jsonl(&String::from_utf8_lossy(&bytes))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// What [`read_jsonl_from`] found after an offset.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonlTail {
    /// The JSON values on the complete lines after the offset, in order.
    pub values: Vec<Value>,
    /// The 0-based line of each value within the bytes read (not the file),
    /// parallel to `values`.
    pub lines: Vec<usize>,
    /// How many complete lines (blank and unparsable ones too) the bytes read held.
    pub line_count: usize,
    /// Byte offset just past the last complete line read. Pass it to the next call.
    pub offset: u64,
}

/// The JSON values appended to `path` after byte `offset`, reading only those
/// bytes, so a poller does not reread the whole file. A final line with no
/// newline is a torn or unfinished write: it is left unread and the returned
/// offset stops before it, so the next call sees it whole. A complete line
/// that is not JSON is skipped. A file that cannot be opened (a missing one)
/// reads nothing and keeps `offset`. An `offset` past the end (the file was
/// truncated or replaced) restarts from 0.
///
/// # Errors
///
/// The file system's error when the open file cannot be sized or read.
pub fn read_jsonl_from(path: &Path, offset: u64) -> io::Result<JsonlTail> {
    let empty = |offset| JsonlTail {
        offset,
        ..JsonlTail::default()
    };
    let Ok(mut file) = File::open(path) else {
        return Ok(empty(offset));
    };
    let size = file.metadata()?.len();
    let offset = if offset > size { 0 } else { offset };
    if offset == size {
        return Ok(empty(offset));
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut buf = Vec::new();
    file.take(size - offset).read_to_end(&mut buf)?;
    let Some(end) = buf.iter().rposition(|&b| b == b'\n') else {
        return Ok(empty(offset));
    };
    let (values, line_count) = parse_jsonl_lines(&String::from_utf8_lossy(&buf[..=end]));
    let (values, lines) = values.into_iter().unzip();
    Ok(JsonlTail {
        values,
        lines,
        line_count,
        offset: offset + u64::try_from(end).unwrap_or(u64::MAX) + 1,
    })
}

/// The byte size of `path`, or 0 when it does not exist or cannot be looked
/// up. Use it as the starting offset for [`read_jsonl_from`].
pub fn jsonl_size(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}
