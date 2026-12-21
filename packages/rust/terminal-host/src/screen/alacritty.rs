//! `alacritty_terminal` as the screen model, with a grid-to-VT serializer.
//!
//! The snapshot writes the scrollback and the visible screen as one stream of
//! rows (see `write_primary`). With the alternate screen active, the primary
//! grid comes first, then `CSI ? 1049 h` and the alternate grid. Then come the
//! saved cursor (`DECSC`), the tab stops, the scroll region (`DECSTBM`, after
//! the cells so the replay scrolls normally), the pen, the G0..G3 charsets, the
//! cursor move, the active charset and the input modes. `Term` keeps the
//! region, tab stops and active charset private; [`Tracked`] mirrors them.
//!
//! Known limits: a pending wrap (cursor just printed in the last column) is
//! lost, and origin mode (`DECOM`) is not restored. A tab stop set (`HTS`)
//! inside an open synchronized update (`CSI ? 2026 h`) is lost too: `Term`
//! buffers the bytes until the block closes, so the stop's column is stale.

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
    /// Whether the last chunk may have ended inside an escape sequence.
    open_sequence: bool,
}

/// Whether an escape sequence may still be open after `bytes`, given whether
/// one was open before them. Errs towards `true`: a wrong `true` only costs
/// the next escape-free chunk a byte-by-byte walk.
fn ends_mid_sequence(bytes: &[u8], open_before: bool) -> bool {
    let is_final = |b: &u8| matches!(*b, 0x40..=0x7e) && *b != b'[';
    match bytes.iter().rposition(|&b| matches!(b, 0x1b | 0x88 | 0x9b)) {
        Some(last) => !bytes[last + 1..].iter().any(is_final),
        None => open_before && !bytes.iter().any(is_final),
    }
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
            open_sequence: false,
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

fn is_default_blank(c: &Cell) -> bool {
    c.c == ' '
        && matches!(c.bg, Color::Named(NamedColor::Background))
        && !c.flags.intersects(Flags::INVERSE | Flags::ALL_UNDERLINES)
}

/// Appends one row of SGR runs and characters, ending with a reset; returns
/// whether it soft-wraps. `keep_first` writes the first cell even when blank:
/// a row another wraps into is reached only by printing on it.
fn write_row(out: &mut String, g: &Grid<Cell>, line: Line, keep_first: bool) -> bool {
    let row = &g[line];
    let cols = g.columns();
    let wrapped = row[Column(cols - 1)].flags.contains(Flags::WRAPLINE);
    let mut end = cols;
    if !wrapped {
        while end > usize::from(keep_first) && is_default_blank(&row[Column(end - 1)]) {
            end -= 1;
        }
    }
    let mut pen: Option<(Color, Color, Flags)> = None;
    for c in 0..end {
        let cell = &row[Column(c)];
        if cell
            .flags
            .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
        {
            continue;
        }
        let attrs = (cell.fg, cell.bg, cell.flags & PEN_FLAGS);
        if pen != Some(attrs) {
            write_sgr(out, attrs.0, attrs.1, attrs.2);
            pen = Some(attrs);
        }
        out.push(cell.c);
        if let Some(z) = cell.zerowidth() {
            out.extend(z);
        }
    }
    out.push_str("\x1b[0m");
    wrapped
}

fn write_modes(out: &mut String, m: TermMode) {
    for (flag, code) in [
        (TermMode::APP_CURSOR, 1),
        (TermMode::BRACKETED_PASTE, 2004),
        (TermMode::MOUSE_REPORT_CLICK, 1000),
        (TermMode::MOUSE_DRAG, 1002),
        (TermMode::MOUSE_MOTION, 1003),
        (TermMode::SGR_MOUSE, 1006),
        (TermMode::FOCUS_IN_OUT, 1004),
        (TermMode::ALTERNATE_SCROLL, 1007),
    ] {
        if m.contains(flag) {
            let _ = write!(out, "\x1b[?{code}h");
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
    let mut wrapped = false;
    for l in top..=last {
        wrapped = write_row(out, g, Line(l), wrapped);
        if l < last && !wrapped {
            out.push_str("\r\n");
        }
    }
}

/// The cells hold mapped characters, so they are written with G0 as ASCII and
/// active; entering the alternate screen copied the primary's charsets. The
/// cursor state written afterwards puts the real ones back.
fn write_alt(out: &mut String, g: &Grid<Cell>) {
    out.push_str("\x1b[2J\x1b(B\x0f");
    for l in 0..g.screen_lines() as i32 {
        let _ = write!(out, "\x1b[{};1H", l + 1);
        write_row(out, g, Line(l), false);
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
        // Only `ESC` or a C1 byte (`0x88` `HTS`, `0x9b` `CSI`) starts one. A
        // chunk without one can only finish a sequence an earlier chunk left
        // open, at its first final byte (`0x40..=0x7e`, not `[`); only the bytes
        // up to there need the byte-by-byte walk.
        let walk = if bytes.iter().any(|&b| matches!(b, 0x1b | 0x88 | 0x9b)) {
            bytes.len()
        } else if !self.open_sequence {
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
        self.open_sequence = ends_mid_sequence(bytes, self.open_sequence);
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
        out.into_bytes()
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
    fn only_a_chunk_that_may_end_mid_sequence_is_open() {
        assert!(ends_mid_sequence(b"abc\x1b", false));
        assert!(ends_mid_sequence(b"\x1b[3", false));
        assert!(!ends_mid_sequence(b"\x1b[3g12", false));
        assert!(!ends_mid_sequence(b"1234\n", false));
        assert!(ends_mid_sequence(b"0;1", true));
        assert!(!ends_mid_sequence(b"0g", true));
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
