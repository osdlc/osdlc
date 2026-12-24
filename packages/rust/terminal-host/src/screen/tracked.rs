//! State `alacritty_terminal` keeps private: the scroll region, the tab stops
//! and the active charset.
//!
//! `Term` exposes the grid, the cursor, the saved cursor and the mode flags,
//! but not these three, and a snapshot has to restore them. [`Tracked`] mirrors
//! them by running the same byte stream through a second `vte::ansi`
//! [`Processor`](alacritty_terminal::vte::ansi::Processor) whose handler
//! implements only the operations that change them, copying `Term`'s own rules
//! (the same clamping, the same resets on `RIS` and on resize). The round-trip
//! tests in `alacritty.rs` replay a snapshot into a real `Term` and probe it,
//! so a drift between this mirror and `Term` fails there.
//!
//! `HTS` and `TBC 0` act on the cursor column, which only `Term` knows. The
//! handler therefore records that it needs the column, and `AlacrittyScreen`
//! feeds `Term` up to the end of that sequence before applying it (see
//! `AlacrittyScreen::feed`).

use alacritty_terminal::vte::ansi::{
    CharsetIndex, Handler, NamedPrivateMode, PrivateMode, TabulationClearMode,
};

/// A tab stop every this many columns, as `Term` starts with.
const DEFAULT_TAB_INTERVAL: usize = 8;

/// A tab operation waiting for the cursor column.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum TabOp {
    /// `ESC H`: set a stop at the cursor column.
    Set,
    /// `CSI 0 g`: clear the stop at the cursor column.
    ClearHere,
}

#[derive(Debug)]
pub(super) struct Tracked {
    cols: usize,
    rows: usize,
    /// Half-open, 0-based, as `Term::scroll_region`.
    region: (usize, usize),
    tabs: Vec<bool>,
    active_charset: CharsetIndex,
    pending: Option<TabOp>,
}

impl Tracked {
    pub(super) fn new(cols: usize, rows: usize) -> Self {
        Self {
            cols,
            rows,
            region: (0, rows),
            tabs: default_tabs(cols),
            active_charset: CharsetIndex::G0,
            pending: None,
        }
    }

    /// The model resized. Mirrors `Term::resize`: nothing changes when the size
    /// is the same, the region resets, and the tab stops grow with the columns.
    pub(super) fn resize(&mut self, cols: usize, rows: usize) {
        if (cols, rows) == (self.cols, self.rows) {
            return;
        }
        if cols != self.cols {
            let mut index = self.tabs.len();
            self.tabs.resize_with(cols, || {
                let stop = index.is_multiple_of(DEFAULT_TAB_INTERVAL);
                index += 1;
                stop
            });
        }
        self.cols = cols;
        self.rows = rows;
        self.region = (0, rows);
    }

    /// A tab operation that needs the cursor column, if the last bytes held one.
    pub(super) fn take_pending(&mut self) -> Option<TabOp> {
        self.pending.take()
    }

    /// Applies a pending operation at `column`.
    pub(super) fn apply(&mut self, op: TabOp, column: usize) {
        if let Some(stop) = self.tabs.get_mut(column) {
            *stop = op == TabOp::Set;
        }
    }

    /// The scroll region as 1-based inclusive `(top, bottom)` rows.
    pub(super) fn region(&self) -> (usize, usize) {
        (self.region.0 + 1, self.region.1)
    }

    /// Columns with a tab stop.
    pub(super) fn tab_columns(&self) -> impl Iterator<Item = usize> + '_ {
        self.tabs
            .iter()
            .enumerate()
            .filter_map(|(c, &stop)| stop.then_some(c))
    }

    pub(super) fn active_charset(&self) -> CharsetIndex {
        self.active_charset
    }
}

fn default_tabs(cols: usize) -> Vec<bool> {
    (0..cols)
        .map(|i| i.is_multiple_of(DEFAULT_TAB_INTERVAL))
        .collect()
}

impl Handler for Tracked {
    fn set_scrolling_region(&mut self, top: usize, bottom: Option<usize>) {
        let bottom = bottom.unwrap_or(self.rows);
        if top >= bottom {
            return;
        }
        // `top` is 1-based; `Term` stores `top - 1` and the open end `bottom`.
        self.region = (top.saturating_sub(1).min(self.rows), bottom.min(self.rows));
    }

    /// `DECCOLM`: `Term` keeps its width, but resets the region either way.
    fn set_private_mode(&mut self, mode: PrivateMode) {
        if matches!(mode, PrivateMode::Named(NamedPrivateMode::ColumnMode)) {
            self.set_scrolling_region(1, None);
        }
    }

    fn unset_private_mode(&mut self, mode: PrivateMode) {
        self.set_private_mode(mode);
    }

    fn set_horizontal_tabstop(&mut self) {
        self.pending = Some(TabOp::Set);
    }

    fn clear_tabs(&mut self, mode: TabulationClearMode) {
        match mode {
            TabulationClearMode::Current => self.pending = Some(TabOp::ClearHere),
            TabulationClearMode::All => self.tabs.fill(false),
        }
    }

    fn set_active_charset(&mut self, index: CharsetIndex) {
        self.active_charset = index;
    }

    /// `RIS`.
    fn reset_state(&mut self) {
        self.active_charset = CharsetIndex::G0;
        self.region = (0, self.rows);
        self.tabs = default_tabs(self.cols);
    }
}
