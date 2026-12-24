//! `alacritty_terminal` as the screen model, with a grid-to-VT serializer.
//!
//! The snapshot writes the scrollback and the visible screen as one stream of
//! rows (see `write_primary`). With the alternate screen active, the primary
//! grid comes first, then `CSI ? 1049 h` and the alternate grid. Then come the
//! saved cursor (`DECSC`), the tab stops, the scroll region (`DECSTBM`, after
//! the cells so the replay scrolls normally), the pen, the G0..G3 charsets, the
//! cursor move, the active charset and the modes. Last come the bytes fed so
//! far that the grid does not show yet (`AlacrittyScreen::open`). `Term` keeps
//! the region, tab stops and active charset private; [`Tracked`] mirrors them.
//!
//! Known limits: a pending wrap (cursor just printed in the last column) is
//! lost. Origin mode (`DECOM`), the cursor's shape, underline colors and
//! hyperlinks are not restored, nor the character that `REP` (`CSI b`) repeats.
//! A tab stop set (`HTS`) inside a synchronized
//! update (`CSI ? 2026 h`) is lost too: `Term` buffers the bytes until the
//! block closes, so the stop's column is stale.

use std::fmt::Write as _;

use alacritty_terminal::event::{Event, EventListener};
use alacritty_terminal::grid::{Charsets, Cursor, Dimensions, Grid};
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::{Config, Term, TermMode};
use alacritty_terminal::vte::ansi::{CharsetIndex, StandardCharset};
use alacritty_terminal::vte::ansi::{Color, NamedColor, Processor, StdSyncHandler};

use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::tracked::Tracked;
use super::{ScreenFactory, ScreenSnapshot};

/// Lines of scrollback the model keeps.
const SCROLLBACK: usize = 10_000;

/// The longest unfinished sequence kept for a snapshot. In practice only a
/// string (`OSC`, `DCS`) gets longer, such as an image; past this only its
/// introducer is kept, so a view that attaches inside it still skips the rest.
const OPEN_MAX: usize = 64 * 1024;

struct Size {
    cols: usize,
    rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

/// Collects what `Term` writes back to the program (`PtyWrite`). Requests that
/// need the app (colors, clipboard, pixel sizes) go unanswered, and kitty
/// keyboard support is reported absent, as `Config::default()` leaves it off.
#[derive(Clone, Default)]
struct Replies(Arc<Mutex<Vec<u8>>>);

impl EventListener for Replies {
    fn send_event(&self, event: Event) {
        if let Event::PtyWrite(text) = event {
            self.0
                .lock()
                .expect("replies lock")
                .extend_from_slice(text.as_bytes());
        }
    }
}

/// A headless `alacritty_terminal` grid.
pub struct AlacrittyScreen {
    term: Term<Replies>,
    parser: Processor<StdSyncHandler>,
    /// State `Term` does not expose, fed the same bytes through `shadow`.
    tracked: Tracked,
    shadow: Processor<StdSyncHandler>,
    replies: Replies,
    /// What was fed but has not reached the grid: the bytes of an open
    /// synchronized update, else of an unfinished sequence or character. The
    /// snapshot ends with them, as the stream goes on from there.
    open: Vec<u8>,
}

/// The length of the escape sequence that `seq` starts with, by the rules of
/// `vte`'s parser; `None` while it has no end yet. `seq[0]` is `ESC`. One case
/// differs: a `0x9c` in a malformed `DCS` ends it here, and `vte` reads on.
fn sequence_len(seq: &[u8]) -> Option<usize> {
    let aborts = |b: u8| matches!(b, 0x18 | 0x1a);
    // Other controls take effect at once and leave the sequence open.
    let kind = 1 + seq[1..]
        .iter()
        .position(|&b| aborts(b) || matches!(b, 0x20..=0x7e))?;
    let ends = |b: u8| {
        aborts(b)
            || match seq[kind] {
                b'[' => matches!(b, 0x40..=0x7e),
                b']' => b == 0x07,
                b'P' => b == 0x9c,
                b'X' | b'^' | b'_' => false,
                _ => matches!(b, 0x30..=0x7e),
            }
    };
    if !matches!(
        seq[kind],
        b'[' | b']' | b'P' | b'X' | b'^' | b'_' | 0x20..=0x2f
    ) {
        return Some(kind + 1);
    }
    // `vte` takes `0x9c` for the end of a `DCS` only after its final byte.
    let mut in_data = seq[kind] != b'P';
    let end = seq[kind + 1..].iter().position(|&b| {
        let end = ends(b) && (in_data || b != 0x9c);
        in_data |= matches!(b, 0x40..=0x7e);
        end
    })?;
    Some(kind + 1 + end + 1)
}

/// The end of `bytes` that a parser which read them is still inside: an escape
/// sequence or a UTF-8 character with more to come. Empty when there is none.
/// `bytes` start outside of both.
fn unfinished(bytes: &[u8]) -> &[u8] {
    let mut text = bytes;
    // An `ESC` ends whatever sequence was open, so only the last one matters.
    if let Some(esc) = bytes.iter().rposition(|&b| b == 0x1b) {
        match sequence_len(&bytes[esc..]) {
            Some(len) => text = &bytes[esc + len..],
            None => return &bytes[esc..],
        }
    }
    let is_cut = |i: &usize| {
        std::str::from_utf8(&text[*i..])
            .is_err_and(|e| e.valid_up_to() == 0 && e.error_len().is_none())
    };
    let start = (text.len().saturating_sub(3)..text.len()).find(is_cut);
    &text[start.unwrap_or(text.len())..]
}

impl AlacrittyScreen {
    /// A blank screen of `cols` by `rows`, with 10,000 lines of scrollback.
    #[must_use]
    pub fn new(cols: u16, rows: u16) -> Self {
        let config = Config {
            scrolling_history: SCROLLBACK,
            ..Config::default()
        };
        let size = Size {
            cols: usize::from(cols.max(1)),
            rows: usize::from(rows.max(1)),
        };
        let replies = Replies::default();
        Self {
            term: Term::new(config, &size, replies.clone()),
            parser: Processor::new(),
            tracked: Tracked::new(size.cols, size.rows),
            shadow: Processor::new(),
            replies,
            open: Vec::new(),
        }
    }

    /// A [`ScreenFactory`] for [`crate::HostConfig::screen`].
    pub fn factory() -> ScreenFactory {
        Arc::new(|cols, rows| Box::new(Self::new(cols, rows)))
    }

    /// Lines of scrollback currently held (primary screen).
    #[cfg(test)]
    fn scrollback_len(&self) -> usize {
        self.term.grid().history_size()
    }

    #[cfg(test)]
    fn alt_screen(&self) -> bool {
        self.term.mode().contains(TermMode::ALT_SCREEN)
    }

    /// Plain text of every line, history first.
    #[cfg(test)]
    fn text(&self) -> Vec<String> {
        let g = self.term.grid();
        let top = -(g.history_size() as i32);
        (top..g.screen_lines() as i32)
            .map(|l| {
                let row = &g[Line(l)];
                (0..g.columns())
                    .map(|c| row[Column(c)].c)
                    .collect::<String>()
                    .trim_end()
                    .to_owned()
            })
            .collect()
    }

    fn in_sync(&self) -> bool {
        self.parser.sync_timeout().sync_timeout().is_some()
    }

    /// Ends a synchronized update (`CSI ? 2026 h`) open past its timeout.
    /// `Processor` only records the deadline, so `feed` and `snapshot` call this.
    /// Both parsers end together, keeping `Term` and [`Tracked`] in step.
    fn end_expired_sync(&mut self) {
        let now = Instant::now();
        let deadline = |p: &Processor<StdSyncHandler>| p.sync_timeout().sync_timeout();
        if !deadline(&self.parser)
            .into_iter()
            .chain(deadline(&self.shadow))
            .any(|t| t <= now)
        {
            return;
        }
        if deadline(&self.parser).is_some() {
            self.parser.stop_sync(&mut self.term);
            self.open = unfinished(&self.open).to_vec();
        }
        if deadline(&self.shadow).is_some() {
            self.shadow.stop_sync(&mut self.tracked);
            if let Some(op) = self.tracked.take_pending() {
                let column = self.term.grid().cursor.point.column.0;
                self.tracked.apply(op, column);
            }
        }
    }
}

fn sgr_color(out: &mut String, c: Color, fg: bool) {
    let (base, default) = if fg { (30, 39) } else { (40, 49) };
    match c {
        Color::Named(n) => {
            let i = n as usize;
            if i < 8 {
                let _ = write!(out, ";{}", base + i);
            } else if i < 16 {
                let _ = write!(out, ";{}", base + 60 + i - 8);
            } else {
                let _ = write!(out, ";{default}");
            }
        }
        Color::Indexed(i) => {
            let _ = write!(out, ";{};5;{i}", base + 8);
        }
        Color::Spec(rgb) => {
            let _ = write!(out, ";{};2;{};{};{}", base + 8, rgb.r, rgb.g, rgb.b);
        }
    }
}

/// The cell flags a pen carries.
const PEN_FLAGS: Flags = Flags::BOLD
    .union(Flags::DIM)
    .union(Flags::ITALIC)
    .union(Flags::INVERSE)
    .union(Flags::HIDDEN)
    .union(Flags::STRIKEOUT)
    .union(Flags::ALL_UNDERLINES);

/// One SGR that resets the pen, then sets exactly these attributes and colors.
fn write_sgr(out: &mut String, fg: Color, bg: Color, f: Flags) {
    out.push_str("\x1b[0");
    for (flag, code) in [
        (Flags::BOLD, "1"),
        (Flags::DIM, "2"),
        (Flags::ITALIC, "3"),
        (Flags::UNDERLINE, "4"),
        (Flags::UNDERCURL, "4:3"),
        (Flags::DOTTED_UNDERLINE, "4:4"),
        (Flags::DASHED_UNDERLINE, "4:5"),
        (Flags::INVERSE, "7"),
        (Flags::HIDDEN, "8"),
        (Flags::STRIKEOUT, "9"),
        (Flags::DOUBLE_UNDERLINE, "21"),
    ] {
        if f.contains(flag) {
            let _ = write!(out, ";{code}");
        }
    }
    sgr_color(out, fg, true);
    sgr_color(out, bg, false);
    out.push('m');
}

/// The character to write for `c`. `Term` keeps a tab in the first cell it
/// skipped, and blanks in the rest: written as a tab it would move the cursor
/// over cells that are then written too.
fn printed(c: &Cell) -> char {
    if c.c == '\t' { ' ' } else { c.c }
}

fn is_default_blank(c: &Cell) -> bool {
    printed(c) == ' '
        && matches!(c.bg, Color::Named(NamedColor::Background))
        && !c
            .flags
            .intersects(Flags::INVERSE | Flags::ALL_UNDERLINES | Flags::STRIKEOUT)
}

/// A cell of a wide character that is not simply written.
enum WidePart {
    /// Covered by the wide character beside it, which moves the cursor over it.
    Spacer,
    /// Its other half was erased or shifted away. Written as a blank, so the
    /// cells after it keep their columns.
    Orphan,
}

/// Which part of a wide character the cell at `col` is, if any. `wraps`: the
/// next row is printed on from this one.
fn wide_part(g: &Grid<Cell>, line: Line, col: usize, wraps: bool) -> Option<WidePart> {
    let has = |line: Line, col: usize, flag: Flags| {
        col < g.columns() && g[line][Column(col)].flags.contains(flag)
    };
    let whole = |line: Line, col: usize| {
        has(line, col, Flags::WIDE_CHAR) && has(line, col + 1, Flags::WIDE_CHAR_SPACER)
    };
    let covered = if has(line, col, Flags::WIDE_CHAR) {
        return (!whole(line, col)).then_some(WidePart::Orphan);
    } else if has(line, col, Flags::WIDE_CHAR_SPACER) {
        col > 0 && whole(line, col - 1)
    } else if has(line, col, Flags::LEADING_WIDE_CHAR_SPACER) {
        // The last column, left empty because the character did not fit there:
        // printing it on the next row is what wraps past this cell.
        wraps && line < g.bottommost_line() && whole(line + 1, 0)
    } else {
        return None;
    };
    Some(if covered {
        WidePart::Spacer
    } else {
        WidePart::Orphan
    })
}

/// Appends one row of SGR runs and characters, ending with a reset. `wraps`
/// writes every column, so that the next row's first character wraps.
/// `wrapped_into` is a row that such a wrap reaches: its first cell is written
/// even when blank, as only printing on it gets there.
fn write_row(out: &mut String, g: &Grid<Cell>, line: Line, wraps: bool, wrapped_into: bool) {
    let row = &g[line];
    let cols = g.columns();
    let mut end = cols;
    if !wraps {
        while end > usize::from(wrapped_into) && is_default_blank(&row[Column(end - 1)]) {
            end -= 1;
        }
    }
    let mut pen: Option<(Color, Color, Flags)> = None;
    for c in 0..end {
        let cell = &row[Column(c)];
        let ch = match wide_part(g, line, c, wraps) {
            Some(WidePart::Spacer) => continue,
            Some(WidePart::Orphan) => ' ',
            None => printed(cell),
        };
        let attrs = (cell.fg, cell.bg, cell.flags & PEN_FLAGS);
        if pen != Some(attrs) {
            write_sgr(out, attrs.0, attrs.1, attrs.2);
            pen = Some(attrs);
        }
        out.push(ch);
        if let Some(z) = cell.zerowidth().filter(|_| ch != ' ' || cell.c == ' ') {
            out.extend(z);
        }
    }
    out.push_str("\x1b[0m");
    if wrapped_into && end < cols {
        // A wrap that scrolls fills the new row with the pen's background.
        out.push_str("\x1b[K");
    }
}

fn write_modes(out: &mut String, m: TermMode) {
    for (flag, code) in [
        (TermMode::APP_CURSOR, 1),
        (TermMode::BRACKETED_PASTE, 2004),
        (TermMode::MOUSE_REPORT_CLICK, 1000),
        (TermMode::MOUSE_DRAG, 1002),
        (TermMode::MOUSE_MOTION, 1003),
        (TermMode::SGR_MOUSE, 1006),
        (TermMode::UTF8_MOUSE, 1005),
        (TermMode::FOCUS_IN_OUT, 1004),
    ] {
        if m.contains(flag) {
            let _ = write!(out, "\x1b[?{code}h");
        }
    }
    // On in a fresh terminal, so the program may have turned them off.
    for (flag, code) in [(TermMode::LINE_WRAP, 7), (TermMode::ALTERNATE_SCROLL, 1007)] {
        let set = if m.contains(flag) { 'h' } else { 'l' };
        let _ = write!(out, "\x1b[?{code}{set}");
    }
    for (flag, code) in [(TermMode::INSERT, 4), (TermMode::LINE_FEED_NEW_LINE, 20)] {
        if m.contains(flag) {
            let _ = write!(out, "\x1b[{code}h");
        }
    }
    out.push_str(if m.contains(TermMode::APP_KEYPAD) {
        "\x1b="
    } else {
        "\x1b>"
    });
    out.push_str(if m.contains(TermMode::SHOW_CURSOR) {
        "\x1b[?25h"
    } else {
        "\x1b[?25l"
    });
}

fn goto(out: &mut String, p: Point) {
    let _ = write!(out, "\x1b[{};{}H", p.line.0 + 1, p.column.0 + 1);
}

/// Designates G0..G3 for the cursor now in force.
fn write_charsets(out: &mut String, cs: &Charsets) {
    for (index, intro) in [
        (CharsetIndex::G0, '('),
        (CharsetIndex::G1, ')'),
        (CharsetIndex::G2, '*'),
        (CharsetIndex::G3, '+'),
    ] {
        let set = match cs[index] {
            StandardCharset::Ascii => 'B',
            StandardCharset::SpecialCharacterAndLineDrawing => '0',
        };
        let _ = write!(out, "\x1b{intro}{set}");
    }
}

/// Makes the cursor now in force this one: pen, charsets, position.
fn write_cursor_state(out: &mut String, c: &Cursor<Cell>) {
    write_sgr(
        out,
        c.template.fg,
        c.template.bg,
        c.template.flags & PEN_FLAGS,
    );
    write_charsets(out, &c.charsets);
    goto(out, c.point);
}

/// Makes the saved cursor (`DECSC`) the grid's: sets it up as the cursor,
/// then saves. The cursor is left wherever this put it; the caller moves it.
fn write_saved_cursor(out: &mut String, g: &Grid<Cell>) {
    write_cursor_state(out, &g.saved_cursor);
    out.push_str("\x1b7");
}

/// The state `Term` keeps outside the grid: tab stops, then the scroll region.
/// `DECSTBM` homes the cursor, so the caller moves it afterwards.
fn write_global_state(out: &mut String, t: &Tracked) {
    out.push_str("\x1b[3g");
    for c in t.tab_columns() {
        let _ = write!(out, "\x1b[{}G\x1bH", c + 1);
    }
    let (top, bottom) = t.region();
    let _ = write!(out, "\x1b[{top};{bottom}r");
}

/// `SO` or `SI` for the active charset. `alacritty_terminal` ignores `ESC n`
/// and `ESC o`, so G2 and G3 are never active.
fn write_active_charset(out: &mut String, t: &Tracked) {
    out.push(if t.active_charset() == CharsetIndex::G1 {
        '\x0e'
    } else {
        '\x0f'
    });
}

/// History then screen as one stream; the screen scrolls the history up.
fn write_primary(out: &mut String, g: &Grid<Cell>) {
    let top = -(g.history_size() as i32);
    let last = g.screen_lines() as i32 - 1;
    let last_column = Column(g.columns() - 1);
    let mut wrapped_into = false;
    for l in top..=last {
        let wraps = g[Line(l)][last_column].flags.contains(Flags::WRAPLINE);
        write_row(out, g, Line(l), wraps, wrapped_into);
        wrapped_into = wraps;
        if l < last && !wraps {
            out.push_str("\r\n");
        }
    }
}

/// The cells hold mapped characters, so they are written with G0 as ASCII and
/// active; entering the alternate screen copied the primary's charsets. The
/// cursor state written afterwards puts the real ones back.
fn write_alt(out: &mut String, g: &Grid<Cell>) {
    out.push_str("\x1b[0m\x1b[2J\x1b(B\x0f");
    for l in 0..g.screen_lines() as i32 {
        let _ = write!(out, "\x1b[{};1H", l + 1);
        write_row(out, g, Line(l), false, false);
    }
}

impl ScreenSnapshot for AlacrittyScreen {
    fn feed(&mut self, bytes: &[u8]) {
        self.end_expired_sync();
        // `HTS` and `TBC 0` act on the cursor column, which only `Term` knows.
        // When `take_pending` reports one at byte `i`, `Term` is fed through `i`
        // and no further, so the column it reports is the one the sequence
        // acted on.
        //
        // Only `ESC` starts one: `vte` ignores the C1 forms. A chunk without an
        // `ESC` can only finish a sequence an earlier chunk left open, at its
        // first final byte (`0x40..=0x7e`, not `[`); only the bytes up to there
        // need the byte-by-byte walk.
        let walk = if bytes.contains(&0x1b) || self.in_sync() {
            bytes.len()
        } else if self.open.first() != Some(&0x1b) {
            0
        } else {
            bytes
                .iter()
                .position(|&b| matches!(b, 0x40..=0x7e) && b != b'[')
                .map_or(bytes.len(), |i| i + 1)
        };
        let mut start = 0;
        for (i, b) in bytes[..walk].iter().enumerate() {
            self.shadow
                .advance(&mut self.tracked, std::slice::from_ref(b));
            if let Some(op) = self.tracked.take_pending() {
                self.parser.advance(&mut self.term, &bytes[start..=i]);
                start = i + 1;
                let column = self.term.grid().cursor.point.column.0;
                self.tracked.apply(op, column);
            }
        }
        self.shadow.advance(&mut self.tracked, &bytes[walk..]);
        self.parser.advance(&mut self.term, &bytes[start..]);

        self.open.extend_from_slice(bytes);
        let keep = if self.in_sync() {
            self.parser.sync_bytes_count()
        } else {
            unfinished(&self.open).len()
        };
        self.open.drain(..self.open.len().saturating_sub(keep));
        if !self.in_sync() && self.open.len() > OPEN_MAX {
            // `ESC` and the byte that says which sequence this is.
            let kind = self.open.iter().copied().find(|b| matches!(b, 0x20..=0x7e));
            self.open.truncate(1);
            self.open.extend(kind);
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let (cols, rows) = (usize::from(cols.max(1)), usize::from(rows.max(1)));
        self.term.resize(Size { cols, rows });
        self.tracked.resize(cols, rows);
    }

    fn snapshot(&mut self) -> Vec<u8> {
        self.end_expired_sync();
        let mut out = String::new();
        let mode = *self.term.mode();
        if mode.contains(TermMode::ALT_SCREEN) {
            // The primary grid is private while the alternate is active, so
            // swap to reach it and back. Swapping in clears the alternate grid
            // and its cursor, so it is restored by value: replaying the captured
            // bytes would run through the live parser (mid-sequence between
            // feeds) and the live charset and origin mode.
            let alt_grid = self.term.grid().clone();
            let mut alt = String::new();
            write_alt(&mut alt, &alt_grid);
            write_saved_cursor(&mut alt, &alt_grid);
            self.term.swap_alt();
            write_primary(&mut out, self.term.grid());
            write_cursor_state(&mut out, &self.term.grid().cursor);
            out.push_str("\x1b[?1049h");
            out.push_str(&alt);
            self.term.swap_alt();
            *self.term.grid_mut() = alt_grid;
            write_global_state(&mut out, &self.tracked);
            write_cursor_state(&mut out, &self.term.grid().cursor);
        } else {
            write_primary(&mut out, self.term.grid());
            write_saved_cursor(&mut out, self.term.grid());
            write_global_state(&mut out, &self.tracked);
            write_cursor_state(&mut out, &self.term.grid().cursor);
        }
        write_active_charset(&mut out, &self.tracked);
        write_modes(&mut out, mode);
        let mut out = out.into_bytes();
        if self.in_sync() {
            out.extend_from_slice(b"\x1b[?2026h");
            out.extend_from_slice(&self.open);
        } else {
            // A control inside a sequence has already taken effect, or has none
            // inside a string.
            let is_done = |b: &u8| *b < 0x20 && *b != 0x1b;
            out.extend(self.open.iter().copied().filter(|b| !is_done(b)));
        }
        out
    }

    fn take_replies(&mut self) -> Vec<u8> {
        std::mem::take(&mut *self.replies.0.lock().expect("replies lock"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const COLS: u16 = 80;
    const ROWS: u16 = 24;

    /// 100 colored lines, so 77 of them scroll into history, then a prompt.
    fn shell_output() -> Vec<u8> {
        let mut v = Vec::new();
        for i in 0..100 {
            v.extend(
                format!(
                    "\x1b[3{}mline {i}\x1b[0m plain \x1b[1mbold\x1b[0m\r\n",
                    i % 8
                )
                .bytes(),
            );
        }
        v.extend(b"$ vim file");
        v
    }

    #[test]
    fn queries_are_answered_once() {
        let mut s = AlacrittyScreen::new(COLS, ROWS);
        s.feed(b"ab\x1b[c\x1b[6n");
        assert_eq!(s.take_replies(), b"\x1b[?6c\x1b[1;3R");
        assert!(s.take_replies().is_empty());
        // No kitty keyboard support is claimed.
        s.feed(b"\x1b[?u");
        assert!(s.take_replies().is_empty());
    }

    /// What vim paints on entering the alternate screen.
    fn vim_like() -> Vec<u8> {
        let mut v = b"\x1b[?1049h\x1b[2J\x1b[H".to_vec();
        for r in 1..ROWS {
            v.extend(format!("\x1b[{r};1H~").bytes());
        }
        v.extend(b"\x1b[1;1Hhello vim\x1b[24;1H\x1b[7m-- INSERT --\x1b[0m\x1b[1;6H");
        v
    }

    /// `input` fed to one model, its snapshot replayed into a fresh one.
    fn roundtrip(input: &[u8]) -> (AlacrittyScreen, AlacrittyScreen) {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(input);
        let snap = a.snapshot();
        let mut b = AlacrittyScreen::new(COLS, ROWS);
        b.feed(b"\x1bc");
        b.feed(&snap);
        (a, b)
    }

    #[test]
    fn restores_scrollback() {
        let (mut a, mut b) = roundtrip(&shell_output());
        assert!(
            a.scrollback_len() >= 70,
            "scrollback {}",
            a.scrollback_len()
        );
        assert_eq!(a.scrollback_len(), b.scrollback_len());
        assert_eq!(a.text(), b.text());
        assert_eq!(a.snapshot(), b.snapshot(), "colors, bold and cursor too");
    }

    #[test]
    fn restores_the_alternate_screen_and_the_primary_behind_it() {
        let mut input = shell_output();
        input.extend(vim_like());
        let (mut a, mut b) = roundtrip(&input);
        assert!(a.alt_screen() && b.alt_screen());
        assert_eq!(a.text(), b.text(), "alternate screen text");
        assert_eq!(a.snapshot(), b.snapshot());
        // Quitting the editor shows the primary screen, scrollback intact.
        a.feed(b"\x1b[?1049l");
        b.feed(b"\x1b[?1049l");
        assert!(!b.alt_screen());
        assert_eq!(a.scrollback_len(), b.scrollback_len());
        assert_eq!(a.text(), b.text());
        assert_eq!(a.snapshot(), b.snapshot());
    }

    #[test]
    fn taking_a_snapshot_does_not_change_the_screen() {
        let mut input = shell_output();
        input.extend(vim_like());
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(&input);
        let before = a.text();
        let first = a.snapshot();
        assert_eq!(a.text(), before);
        assert_eq!(a.snapshot(), first);
    }

    #[test]
    fn restores_input_modes() {
        let (_, b) = roundtrip(b"\x1b[?2004h\x1b[?1h\x1b[?25l\x1b[?1000h\x1b[?1006hhi");
        let m = *b.term.mode();
        assert!(m.contains(TermMode::BRACKETED_PASTE | TermMode::APP_CURSOR));
        assert!(m.contains(TermMode::MOUSE_REPORT_CLICK | TermMode::SGR_MOUSE));
        assert!(!m.contains(TermMode::SHOW_CURSOR));
    }

    #[test]
    fn restores_the_modes_that_change_how_text_is_written() {
        for (input, probe) in [
            (&b"\x1b[?7l"[..], &b"0123456789\x1b[1;78Habcdef"[..]),
            (b"abc\x1b[1G\x1b[4h", b"xy"),
            (b"\x1b[20h", b"one\ntwo"),
        ] {
            let (a, b) = assert_restored(input, probe);
            assert_eq!(a.term.mode(), b.term.mode());
        }
        let (a, b) = roundtrip(b"\x1b[?1007l\x1b[?1005h");
        assert!(!b.term.mode().contains(TermMode::ALTERNATE_SCROLL));
        assert_eq!(a.term.mode(), b.term.mode());
    }

    /// `input` round-tripped at a small size; the text must match.
    fn small_roundtrip(input: &[u8]) -> Vec<String> {
        let mut a = AlacrittyScreen::new(12, 4);
        a.feed(input);
        let mut b = AlacrittyScreen::new(12, 4);
        b.feed(&a.snapshot());
        // `Term` keeps a tab in the cell it was printed on; the replay has a blank.
        let text: Vec<_> = a.text().iter().map(|l| l.replace('\t', " ")).collect();
        let shown: Vec<_> = text.iter().map(|l| l.trim_end().to_owned()).collect();
        assert_eq!(b.text(), shown);
        assert_eq!(a.snapshot(), b.snapshot());
        shown
    }

    #[test]
    fn text_after_a_tab_keeps_its_column() {
        assert_eq!(small_roundtrip(b"a\tb")[0], "a       b");
        assert_eq!(small_roundtrip(b"\x1b[?1049h\tb")[0], "        b");
    }

    #[test]
    fn text_after_half_a_wide_character_keeps_its_column() {
        // The first half of the first character erased, then the second half of the last.
        let text = small_roundtrip("\u{4e16}\u{754c}x\x1b[1G\x1b[1X".as_bytes());
        assert_eq!(text[0], "  \u{754c} x");
        // `a` holds the half character, `b` a blank, so only the columns are compared.
        let mut a = AlacrittyScreen::new(12, 4);
        a.feed("\u{4e16}x\x1b[2G\x1b[1X".as_bytes());
        let mut b = AlacrittyScreen::new(12, 4);
        b.feed(&a.snapshot());
        assert_eq!(b.text()[0], "  x");
    }

    #[test]
    fn a_wide_character_that_did_not_fit_still_wraps() {
        let text = small_roundtrip("abcdefghijk\u{4e16}z".as_bytes());
        assert_eq!(text[..2], ["abcdefghijk", "\u{4e16} z"]);
    }

    #[test]
    fn a_background_color_does_not_spread_past_its_text() {
        let blank = |s: &AlacrittyScreen, line: i32, col: usize| {
            is_default_blank(&s.term.grid()[Line(line)][Column(col)])
        };
        // Lines above push the wrapped one to the bottom of the replay, where it scrolls.
        let mut a = AlacrittyScreen::new(12, 4);
        a.feed(b"\x1b[42mabcdefghijklmno\x1b[0m\x1b[1;1H\x1b[2T\x1b[4;4H");
        assert!(blank(&a, 3, 3));
        let mut b = AlacrittyScreen::new(12, 4);
        b.feed(&a.snapshot());
        assert_eq!(b.text(), a.text());
        assert!(blank(&b, 3, 3));
        // The primary screen's pen colors nothing on the alternate one.
        let mut a = AlacrittyScreen::new(12, 4);
        a.feed(b"\x1b[?1049h\x1b[?1049l\x1b[42m\x1b[?1049h\x1b[0m\x1b[2J");
        assert!(blank(&a, 2, 5));
        let mut b = AlacrittyScreen::new(12, 4);
        b.feed(&a.snapshot());
        assert!(blank(&b, 2, 5));
    }

    #[test]
    fn column_mode_resets_the_scroll_region() {
        let (a, _) = assert_restored(b"\x1b[5;15r\x1b[?3l\x1b[24;1H", b"x\r\ny");
        assert_eq!(a.tracked.region(), (1, 24));
    }

    #[test]
    fn a_snapshot_taken_anywhere_in_the_stream_joins_what_follows() {
        let stream =
            "\x1b[31mred\x1b[0m \u{2500}\u{1f600} \x1b]0;title\x07\x1b]2;t\x1b\\\x1b(0q\x1b(B\
                      \x1bPq#0\x1b\\\x1b[?2026h\x1b[2;3Hsync \u{2500}\x1b[1m\x1b[?2026lend"
                .as_bytes();
        for cut in 0..=stream.len() {
            let mut a = AlacrittyScreen::new(COLS, ROWS);
            a.feed(&stream[..cut]);
            let mut b = AlacrittyScreen::new(COLS, ROWS);
            b.feed(b"\x1bc");
            b.feed(&a.snapshot());
            a.feed(&stream[cut..]);
            b.feed(&stream[cut..]);
            assert_eq!(a.text(), b.text(), "cut at {cut}");
            assert_eq!(state(&a), state(&b), "cut at {cut}");
            assert_eq!(a.snapshot(), b.snapshot(), "cut at {cut}");
        }
    }

    #[test]
    fn a_control_inside_an_unfinished_sequence_is_not_repeated() {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(b"a\x1b[3\r\n1");
        let mut b = AlacrittyScreen::new(COLS, ROWS);
        b.feed(&a.snapshot());
        a.feed(b"mb");
        b.feed(b"mb");
        assert_eq!(b.text()[..2], ["a", "b"]);
        assert_eq!(state(&a), state(&b));
    }

    #[test]
    fn a_very_long_unfinished_string_is_not_kept() {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(b"\x1b\r\x7f]52;c;");
        for _ in 0..5 {
            a.feed(&[b'x'; 16 * 1024]);
        }
        let snapshot = a.snapshot();
        assert!(snapshot.len() < OPEN_MAX, "{}", snapshot.len());
        // The rest of the string still reads as one.
        let mut b = AlacrittyScreen::new(COLS, ROWS);
        b.feed(&snapshot);
        b.feed(b"xxx\x07ok");
        assert_eq!(b.text()[0], "ok");
    }

    #[test]
    fn soft_wrapped_lines_stay_one_line() {
        let long = "x".repeat(usize::from(COLS) + 10);
        let (a, b) = roundtrip(format!("{long}\r\nnext").as_bytes());
        assert_eq!(a.text(), b.text());
        assert!(b.text().iter().any(|l| l.len() == 80));
    }

    /// Everything the snapshot promises to restore, as comparable values.
    fn state(s: &AlacrittyScreen) -> String {
        let g = s.term.grid();
        let cursor = |c: &Cursor<Cell>| {
            let cs = &c.charsets;
            format!(
                "{:?} fg={:?} bg={:?} flags={:?} charsets={:?}{:?}{:?}{:?}",
                c.point,
                c.template.fg,
                c.template.bg,
                c.template.flags & PEN_FLAGS,
                cs[CharsetIndex::G0],
                cs[CharsetIndex::G1],
                cs[CharsetIndex::G2],
                cs[CharsetIndex::G3],
            )
        };
        format!(
            "cursor: {}\nsaved: {}\nregion: {:?}\ntabs: {:?}\nactive charset: {:?}",
            cursor(&g.cursor),
            cursor(&g.saved_cursor),
            s.tracked.region(),
            s.tracked.tab_columns().collect::<Vec<_>>(),
            s.tracked.active_charset(),
        )
    }

    /// `input` round-tripped, then `probe` fed to both; state, text and snapshot must match before
    /// and after the probe, so a restored piece must behave like the original, not just read back.
    fn assert_restored(input: &[u8], probe: &[u8]) -> (AlacrittyScreen, AlacrittyScreen) {
        let (mut a, mut b) = roundtrip(input);
        assert_eq!(state(&a), state(&b), "state after the replay");
        assert_eq!(a.text(), b.text());
        assert_eq!(a.snapshot(), b.snapshot());
        a.feed(probe);
        b.feed(probe);
        assert_eq!(state(&a), state(&b), "state after the probe");
        assert_eq!(a.text(), b.text(), "text after the probe");
        assert_eq!(a.snapshot(), b.snapshot(), "snapshot after the probe");
        (a, b)
    }

    #[test]
    fn restores_the_pen() {
        let probe = b"x";
        let (_, b) = assert_restored(b"\x1b[1;3;4;38;5;200;48;2;1;2;3mhi", probe);
        let t = &b.term.grid().cursor.template;
        assert!(
            t.flags
                .contains(Flags::BOLD | Flags::ITALIC | Flags::UNDERLINE)
        );
        assert_eq!(t.fg, Color::Indexed(200));
        // The probe's `x` was written in the restored pen.
        let g = b.term.grid();
        let cell = &g[Line(0)][Column(2)];
        assert_eq!(cell.c, 'x');
        assert_eq!(cell.fg, Color::Indexed(200));
        assert!(cell.flags.contains(Flags::BOLD));
    }

    #[test]
    fn restores_the_pen_when_it_is_the_default() {
        let (_, b) = assert_restored(b"\x1b[31mred\x1b[0m plain", b"x");
        assert_eq!(
            b.term.grid().cursor.template.fg,
            Color::Named(NamedColor::Foreground)
        );
    }

    #[test]
    fn restores_the_scroll_region() {
        // Region rows 5..=15, cursor in it, then scroll the region by writing
        // past its bottom.
        let mut input = b"\x1b[1;1Htop\x1b[24;1Hbottom\x1b[5;15r\x1b[15;1H".to_vec();
        input.extend(b"\r\none\r\ntwo");
        let probe = b"\r\nthree\r\nfour\r\nfive";
        let (a, _) = assert_restored(&input, probe);
        assert_eq!(a.tracked.region(), (5, 15));
        let t = a.text();
        assert_eq!(t[0], "top", "above the region stays");
        assert_eq!(t[23], "bottom", "below the region stays");
    }

    #[test]
    fn a_vim_like_program_keeps_scrolling_inside_its_region_after_a_reattach() {
        // A status line on the last row, text scrolling above it.
        let mut input =
            b"\x1b[?1049h\x1b[2J\x1b[1;23r\x1b[24;1H\x1b[7m-- NORMAL --\x1b[0m".to_vec();
        input.extend(b"\x1b[23;1H");
        for i in 0..30 {
            input.extend(format!("\r\nline {i}").bytes());
        }
        let probe = b"\r\nafter a\r\nafter b\r\nafter c";
        let (a, b) = assert_restored(&input, probe);
        assert!(b.alt_screen());
        assert_eq!(
            b.text()[23],
            "-- NORMAL --",
            "the status line never scrolled"
        );
        assert_eq!(b.text()[22], "after c");
        assert_eq!(a.text(), b.text());
    }

    #[test]
    fn restores_tab_stops() {
        // Clear all, then set stops at columns 4 and 13 and, mid-chunk, at 30.
        let input = b"\x1b[3g\x1b[5G\x1bH\x1b[14G\x1bHabc\x1b[31G\x1bH\x1b[1G";
        let (a, _) = assert_restored(input, b"\t1\t2\t3\t4");
        assert_eq!(a.tracked.tab_columns().collect::<Vec<_>>(), [4, 13, 30]);
    }

    #[test]
    fn restores_a_single_cleared_default_tab_stop() {
        let (a, _) = assert_restored(b"\x1b[9G\x1b[0g\x1b[1G", b"\t\tx");
        assert!(!a.tracked.tab_columns().any(|c| c == 8));
    }

    #[test]
    fn tab_stops_set_in_a_chunk_split_mid_sequence_land_on_the_right_column() {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(b"\x1b[3g\x1b[7G\x1b");
        a.feed(b"H\x1b[1G");
        assert_eq!(a.tracked.tab_columns().collect::<Vec<_>>(), [6]);
    }

    #[test]
    fn an_unfinished_sequence_or_character_is_found() {
        for (bytes, open) in [
            (&b"abc\x1b"[..], &b"\x1b"[..]),
            (b"\x1b[1m\x1b[3", b"\x1b[3"),
            (b"\x1b[3g12", b""),
            (b"1234\n", b""),
            (b"\x1b(", b"\x1b("),
            (b"\x1b(B", b""),
            (b"\x1b7", b""),
            (b"\x1b]0;ti", b"\x1b]0;ti"),
            (b"\x1b]0;ti\x07", b""),
            // `ESC` ended the title, so only the terminator's own start is open.
            (b"\x1b]0;ti\x1b", b"\x1b"),
            (b"\x1b]0;ti\x1b\\x", b""),
            (b"\x1bPq#0", b"\x1bPq#0"),
            (b"\x1bPq\x9cx", b""),
            (b"\x1bP1\x9cq", b"\x1bP1\x9cq"),
            (b"\x1b_G", b"\x1b_G"),
            (b"\x1b[3\x18", b""),
            (b"a\xe2\x94", b"\xe2\x94"),
            (b"a\xe2\x94\x80", b""),
            (b"\x1b[m\xf0\x9f\x98", b"\xf0\x9f\x98"),
            (b"\xff", b""),
        ] {
            assert_eq!(
                unfinished(bytes),
                open,
                "{:?}",
                bytes.escape_ascii().to_string()
            );
        }
    }

    #[test]
    fn a_tab_op_finished_by_an_escape_free_chunk_lands_on_the_right_column() {
        // `ESC` at the end of one chunk, `H` alone in the next.
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(b"\x1b[3g\x1b[7G\x1b");
        a.feed(b"H");
        assert_eq!(a.tracked.tab_columns().collect::<Vec<_>>(), [6]);
        a.feed(b"abc\x1b[1G");
        assert_eq!(a.tracked.tab_columns().collect::<Vec<_>>(), [6]);
        // `TBC 0` cut across three chunks, none of the later two with an `ESC`.
        let mut b = AlacrittyScreen::new(COLS, ROWS);
        b.feed(b"\x1b[9G\x1b[");
        b.feed(b"0");
        b.feed(b"gxyz\x1b[1G");
        assert!(!b.tracked.tab_columns().any(|c| c == 8));
        // `ESC` alone, then the rest of `CSI 0 g` and more text.
        let mut c = AlacrittyScreen::new(COLS, ROWS);
        c.feed(b"\x1b[9G\x1b");
        c.feed(b"[0gxyz");
        assert!(!c.tracked.tab_columns().any(|c| c == 8));
    }

    /// `parts` fed one by one with an alternate-screen snapshot taken between
    /// them must leave the model as feeding them alone does.
    fn assert_snapshot_between_feeds_is_harmless(parts: &[&[u8]]) {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        let mut control = AlacrittyScreen::new(COLS, ROWS);
        for (i, part) in parts.iter().enumerate() {
            if i > 0 {
                a.snapshot();
            }
            a.feed(part);
            control.feed(part);
        }
        assert!(a.alt_screen());
        assert_eq!(a.text(), control.text());
        assert_eq!(state(&a), state(&control));
        assert_eq!(a.snapshot(), control.snapshot());
    }

    #[test]
    fn an_alt_screen_snapshot_leaves_a_split_escape_sequence_intact() {
        assert_snapshot_between_feeds_is_harmless(&[
            b"\x1b[?1049h\x1b[2J\x1b[Hhello\x1b[3",
            b"1mred",
        ]);
    }

    #[test]
    fn an_alt_screen_snapshot_leaves_a_split_utf8_character_intact() {
        assert_snapshot_between_feeds_is_harmless(&[b"\x1b[?1049hab\xe2\x94", b"\x80cd"]);
    }

    #[test]
    fn an_alt_screen_snapshot_does_not_undo_an_open_synchronized_update() {
        assert_snapshot_between_feeds_is_harmless(&[
            b"\x1b[?1049h\x1b[2J\x1b[Hold\x1b[?2026h\x1b[1;1HNEW",
            b"\x1b[?2026l",
        ]);
    }

    #[test]
    fn an_alt_screen_snapshot_keeps_the_alt_cells_under_any_charset_or_origin_mode() {
        // The primary cursor's G1 is line drawing, the alternate's ASCII, shifted out.
        assert_snapshot_between_feeds_is_harmless(&[b"\x1b)0\x1b[?1049h\x1b)B\x0ehello", b""]);
        // Origin mode on, inside a region that does not start at row 1.
        assert_snapshot_between_feeds_is_harmless(&[
            b"\x1b[?1049h\x1b[1;1Htop\x1b[5;20r\x1b[?6h\x1b[1;1Hin",
            b"",
        ]);
    }

    #[test]
    fn an_alt_screen_snapshot_replays_the_alt_cells_in_ascii() {
        // The primary cursor's G0 is line drawing; the alternate screen's text is not.
        let (a, b) = roundtrip(b"\x1b(0\x1b[?1049h\x1b(Bhello");
        assert_eq!(a.text()[0], "hello");
        assert_eq!(a.text(), b.text());
    }

    #[test]
    fn a_wrapped_row_whose_continuation_is_blank_keeps_its_row() {
        let mut a = AlacrittyScreen::new(10, 4);
        // The space wraps onto row 2, which is otherwise blank.
        a.feed(b"0123456789 \r\nnext\r\nlast");
        assert_eq!(a.text(), ["0123456789", "", "next", "last"]);
        let mut b = AlacrittyScreen::new(10, 4);
        b.feed(&a.snapshot());
        assert_eq!(a.text(), b.text());
        assert_eq!(state(&a), state(&b));
        assert_eq!(a.snapshot(), b.snapshot());
    }

    #[test]
    fn an_unclosed_synchronized_update_times_out() {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(b"\x1b[?2026hframe");
        std::thread::sleep(std::time::Duration::from_millis(200));
        // A snapshot with no feed after the deadline sees the buffered bytes.
        let snap = String::from_utf8(a.snapshot()).unwrap();
        assert!(snap.contains("frame"), "{snap:?}");
        let mut b = AlacrittyScreen::new(COLS, ROWS);
        b.feed(b"\x1b[?2026hframe");
        std::thread::sleep(std::time::Duration::from_millis(200));
        b.feed(b"\r\n$ prompt\x1b[c");
        assert_eq!(b.text()[..2], ["frame", "$ prompt"]);
        assert_eq!(b.take_replies(), b"\x1b[?6c");
    }

    #[test]
    fn known_limit_a_tab_stop_set_inside_a_synchronized_update_is_lost() {
        let input = b"\x1b[3g\x1b[?2026h\x1b[7G\x1bH\x1b[1G\x1b[?2026l";
        let (mut a, mut b) = roundtrip(input);
        a.feed(b"\t");
        b.feed(b"\t");
        assert_eq!(a.term.grid().cursor.point.column.0, 6);
        assert_ne!(
            b.term.grid().cursor.point.column.0,
            6,
            "update this test if fixed"
        );
    }

    #[test]
    fn restores_charsets_and_the_active_charset() {
        // G0 ASCII, G1 line drawing, shifted out to G1.
        let input = b"\x1b(B\x1b)0\x0e";
        let (a, _) = assert_restored(input, b"qqx");
        assert_eq!(a.tracked.active_charset(), CharsetIndex::G1);
        assert_eq!(a.text()[0], "\u{2500}\u{2500}\u{2502}");
        let (a, _) = assert_restored(b"\x1b(0\x1b)B\x0f", b"q");
        assert_eq!(a.tracked.active_charset(), CharsetIndex::G0);
        assert_eq!(a.text()[0], "\u{2500}");
    }

    #[test]
    fn restores_the_saved_cursor() {
        // Save at (7,5) in red bold with line drawing in G0, move away, reset
        // the pen, then restore on both sides.
        let input = b"\x1b[7;5H\x1b[1;31m\x1b(0\x1b7\x1b[1;1H\x1b(B\x1b[0mtext";
        let (a, b) = assert_restored(input, b"\x1b8q");
        let c = &b.term.grid().cursor;
        assert_eq!((c.point.line.0, c.point.column.0), (6, 5));
        assert!(c.template.flags.contains(Flags::BOLD));
        assert_eq!(a.text()[6], "    \u{2500}");
    }

    #[test]
    fn restores_the_saved_cursor_on_the_alternate_screen() {
        let mut input = shell_output();
        input.extend(b"\x1b[?1049h\x1b[2J\x1b[3;4H\x1b[4m\x1b7\x1b[10;10Hbody\x1b[0m\x1b[1;24r");
        let (a, b) = assert_restored(&input, b"\x1b8z");
        assert!(a.alt_screen() && b.alt_screen());
        // Leaving the alternate screen leaves the primary cursor as it was.
        let leave = b"\x1b[?1049l";
        let (mut a, mut b) = (a, b);
        a.feed(leave);
        b.feed(leave);
        assert_eq!(state(&a), state(&b), "primary state after leaving");
        assert_eq!(a.text(), b.text());
    }

    #[test]
    fn a_resize_resets_the_region_and_grows_the_tab_stops() {
        let mut a = AlacrittyScreen::new(COLS, ROWS);
        a.feed(b"\x1b[3;10r\x1b[3g\x1b[5G\x1bH");
        a.resize(100, 30);
        assert_eq!(a.tracked.region(), (1, 30));
        // The cleared stops stay cleared; the new columns get the defaults.
        assert_eq!(a.tracked.tab_columns().collect::<Vec<_>>(), [4, 80, 88, 96]);
        let mut b = AlacrittyScreen::new(100, 30);
        b.feed(&a.snapshot());
        assert_eq!(state(&a), state(&b));
    }

    #[test]
    fn a_full_reset_clears_the_restorable_state() {
        let (a, _) = assert_restored(b"\x1b[3;10r\x1b[3g\x0e\x1b[1mx\x1bc", b"\t");
        assert_eq!(a.tracked.region(), (1, 24));
        assert_eq!(a.tracked.active_charset(), CharsetIndex::G0);
    }
}
