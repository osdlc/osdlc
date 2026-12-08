//! Text from outside the tool (a file's keys, a path, a message) made safe to
//! print on a terminal, or shown with its hidden characters made visible.

/// `text` with every terminal control removed except line feeds and tabs, so
/// printing it cannot move the cursor, recolor the terminal or set its title.
///
/// Whole escape sequences go:
///
/// - CSI (`ESC [` or `U+009B`) with its parameters and intermediates
///   (`U+0020` to `U+003F`) and its final byte (`U+0040` to `U+007E`). Any
///   other character ends it early and is read by itself.
/// - The strings opened by OSC, DCS, SOS, PM and APC (`ESC ]`, `ESC P`,
///   `ESC X`, `ESC ^`, `ESC _`, or `U+009D`, `U+0090`, `U+0098`, `U+009E`,
///   `U+009F`) through BEL or the string terminator (`ESC \` or `U+009C`). A
///   string stops at any other escape, which starts a new sequence.
/// - Any other escape with its intermediates (`U+0020` to `U+002F`) and final
///   byte (`U+0030` to `U+007E`), such as `ESC c` or the `ESC ( B` of xterm's
///   `tput sgr0`.
///
/// A sequence with no end stops before a line feed, or at the end of the
/// text. An escape before any other character goes alone. Every other C0,
/// DEL and C1 control is dropped, and so are the bidirectional controls: the
/// marks `U+061C`, `U+200E` and `U+200F`, and `U+202A` to `U+202E` and
/// `U+2066` to `U+2069`.
pub fn safe(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\n' | '\t' => out.push(c),
            '\u{1b}' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    skip_csi(&mut chars);
                }
                Some(']' | 'P' | 'X' | '^' | '_') => {
                    chars.next();
                    skip_string(&mut chars);
                }
                Some('\u{20}'..='\u{7e}') => {
                    while chars
                        .next_if(|c| ('\u{20}'..='\u{2f}').contains(c))
                        .is_some()
                    {}
                    chars.next_if(|c| ('\u{30}'..='\u{7e}').contains(c));
                }
                // Only the escape goes; the next character is read on its own.
                _ => {}
            },
            '\u{9b}' => skip_csi(&mut chars),
            '\u{90}' | '\u{98}' | '\u{9d}' | '\u{9e}' | '\u{9f}' => skip_string(&mut chars),
            c if c.is_control() || is_bidi_control(c) => {}
            c => out.push(c),
        }
    }
    out
}

/// [`safe`] for text that must stay on one line (a list entry, a value in
/// brackets): line feeds and tabs show as `\n` and `\t` instead of breaking
/// the line.
pub fn safe_line(text: &str) -> String {
    // Cleaned first: once line feeds and tabs are escaped, an unfinished CSI
    // would end on the `\` and take the line break with it.
    safe(text).replace('\n', "\\n").replace('\t', "\\t")
}

/// `text` with every hidden character shown as a visible escape, so a person
/// sees what the text holds. Unlike [`safe`], nothing is removed.
///
/// **Experimental.**
///
/// Each C0 control, DEL, C1 control, bidirectional control (`U+061C`,
/// `U+200E`, `U+200F`, `U+202A` to `U+202E`, `U+2066` to `U+2069`),
/// zero-width character (`U+200B`, `U+200C`, `U+200D`, `U+2060`, `U+FEFF`),
/// invisible format or filler character (the soft hyphen `U+00AD`, `U+180E`,
/// the invisible operators `U+2061` to `U+2064`, the Hangul fillers
/// `U+115F`, `U+1160`, `U+3164` and `U+FFA0`, and the interlinear annotation
/// characters `U+FFF9` to `U+FFFB`), line or paragraph separator (`U+2028`,
/// `U+2029`) and tag character (`U+E0000` to `U+E007F`) becomes `\u{XXXX}`:
/// its code point in uppercase hex, at least four digits. An escape sequence
/// shows as `\u{001B}[31m`. Line feeds and tabs stay as they are, so the text
/// keeps its lines. An emoji joined by `U+200D` or tag characters shows its
/// parts. Variation selectors (`U+FE00` to `U+FE0F`, `U+E0100` to `U+E01EF`)
/// are left alone, so an emoji still renders.
///
/// The output is for people to read, not to parse back: a backslash in `text`
/// is left as it is, so `\u{001B}` in the output may have been in the input.
///
/// ```
/// assert_eq!(cli_tool::reveal("\u{1b}[31mred\n"), "\\u{001B}[31mred\n");
/// ```
pub fn reveal(text: &str) -> String {
    reveal_with(text, false)
}

/// [`reveal`] for text that must stay on one line: a line feed, tab or
/// carriage return shows as `\n`, `\t` or `\r`, and every other character
/// [`reveal`] escapes shows as `\u{XXXX}`.
///
/// **Experimental.**
///
/// The output is for people to read, not to parse back: a backslash in `text`
/// is left as it is.
///
/// ```
/// assert_eq!(cli_tool::reveal_line("a\u{202e}b\r\n"), "a\\u{202E}b\\r\\n");
/// ```
pub fn reveal_line(text: &str) -> String {
    reveal_with(text, true)
}

/// [`reveal`], or with `line` [`reveal_line`].
fn reveal_with(text: &str, line: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\n' if line => out.push_str("\\n"),
            '\t' if line => out.push_str("\\t"),
            '\r' if line => out.push_str("\\r"),
            '\n' | '\t' => out.push(c),
            c if is_revealed(c) => push_escape(&mut out, c),
            c => out.push(c),
        }
    }
    out
}

/// The characters [`reveal`] shows as an escape. Variation selectors are not
/// among them, so an emoji still renders.
fn is_revealed(c: char) -> bool {
    c.is_control()
        || is_bidi_control(c)
        || matches!(
            c,
            // Zero-width characters.
            '\u{200b}'..='\u{200d}'
                | '\u{2060}'
                | '\u{feff}'
                // Invisible format and filler characters.
                | '\u{ad}'
                | '\u{115f}'
                | '\u{1160}'
                | '\u{180e}'
                | '\u{2061}'..='\u{2064}'
                | '\u{3164}'
                | '\u{ffa0}'
                | '\u{fff9}'..='\u{fffb}'
                // Line and paragraph separators, and tag characters.
                | '\u{2028}'
                | '\u{2029}'
                | '\u{e0000}'..='\u{e007f}'
        )
}

/// `\u{XXXX}`: the code point in uppercase hex, at least four digits.
fn push_escape(out: &mut String, c: char) {
    use std::fmt::Write as _;
    // Writing to a `String` cannot fail.
    let _ = write!(out, "\\u{{{:04X}}}", u32::from(c));
}

/// The bidirectional controls, which reorder the text around them.
fn is_bidi_control(c: char) -> bool {
    matches!(
        c,
        '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
    )
}

/// Skip parameter and intermediate bytes (`U+0020` to `U+003F`) through the
/// final byte (`U+0040` to `U+007E`). Any other character ends the sequence
/// and is left to be read.
fn skip_csi(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    while let Some(c) = chars.next_if(|c| ('\u{20}'..='\u{7e}').contains(c)) {
        if ('\u{40}'..='\u{7e}').contains(&c) {
            break;
        }
    }
}

/// Skip a string through BEL, `U+009C` or `ESC \`. Another escape, or a line
/// feed, ends it and is left to be read.
fn skip_string(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    while let Some(c) = chars.next_if(|&c| c != '\n' && c != '\u{1b}') {
        if matches!(c, '\u{7}' | '\u{9c}') {
            return;
        }
    }
    if chars.peek() == Some(&'\u{1b}') && chars.clone().nth(1) == Some('\\') {
        chars.nth(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_csi_in_both_forms_and_keeps_tab_and_newline() {
        assert_eq!(safe("a\u{1b}[2Jb\u{9b}31mc\td\ne"), "abc\td\ne");
    }

    #[test]
    fn removes_osc_titles() {
        assert_eq!(safe("no \u{1b}]0;pwned\u{7}x."), "no x.");
        assert_eq!(safe("a\u{1b}]0;t\u{1b}\\b"), "ab");
    }

    #[test]
    fn an_unfinished_sequence_stops_at_the_end_of_its_line() {
        assert_eq!(safe("a\u{1b}]0;title\nb"), "a\nb");
        assert_eq!(safe("a\u{9d}title\nb\u{7}c"), "a\nbc");
        assert_eq!(safe("a\u{1b}[31\nb"), "a\nb");
        assert_eq!(safe("a\u{9b}31\n\tb"), "a\n\tb");
        // With no line end after it, it runs to the end of the text.
        assert_eq!(safe("a\u{1b}]0;title"), "a");
    }

    #[test]
    fn an_escape_before_a_control_goes_by_itself() {
        assert_eq!(safe("line1 \u{1b}\nline2"), "line1 \nline2");
        assert_eq!(safe("a\u{1b}\tb"), "a\tb");
        // The second escape still opens its own sequence.
        assert_eq!(safe("a\u{1b}\u{1b}[31mb"), "ab");
        assert_eq!(safe("a\u{1b}\u{9b}31mb"), "ab");
        assert_eq!(safe("a\u{1b}\u{7}b"), "ab");
        assert_eq!(safe("a\u{1b}"), "a");
    }

    #[test]
    fn a_two_character_escape_goes_whole() {
        assert_eq!(safe("a\u{1b}cb"), "ab");
        assert_eq!(safe("a\u{1b}7b\u{1b}8c"), "abc");
    }

    #[test]
    fn an_escape_with_intermediates_goes_whole() {
        assert_eq!(safe("a\u{1b}(Bb"), "ab");
        assert_eq!(safe("a\u{1b}#8b"), "ab");
        assert_eq!(safe("a\u{1b} Fb"), "ab");
        // No final character before the line ends: the line feed stays.
        assert_eq!(safe("a\u{1b}(\nb"), "a\nb");
        assert_eq!(safe("a\u{1b}("), "a");
    }

    #[test]
    fn leaves_plain_text_alone() {
        assert_eq!(safe("héllo wörld"), "héllo wörld");
    }

    #[test]
    fn reveal_shows_invisible_format_and_filler_characters() {
        assert_eq!(reveal("pass\u{ad}word"), "pass\\u{00AD}word");
        assert_eq!(
            reveal_line(
                "a\u{180e}b\u{2061}c\u{2064}d\u{3164}e\u{ffa0}f\u{fff9}g\u{fffb}h\u{115f}\u{1160}"
            ),
            "a\\u{180E}b\\u{2061}c\\u{2064}d\\u{3164}e\\u{FFA0}f\\u{FFF9}g\\u{FFFB}h\\u{115F}\\u{1160}"
        );
    }

    #[test]
    fn reveal_leaves_variation_selectors_alone() {
        let text = "\u{2764}\u{fe0f} \u{1f44d}\u{fe0e} \u{8fbb}\u{e0100}";
        assert_eq!(reveal(text), text);
    }

    #[test]
    fn safe_line_escapes_line_breaks() {
        assert_eq!(safe_line("a\nb\tc\u{1b}[1m"), "a\\nb\\tc");
    }

    #[test]
    fn safe_line_keeps_the_line_break_an_unfinished_sequence_stops_at() {
        assert_eq!(safe_line("a\u{1b}[31\nb"), "a\\nb");
        assert_eq!(safe_line("a\u{1b}]0;t\nb"), "a\\nb");
        assert_eq!(safe_line("a\u{1b}\nb\u{1b}\tc"), "a\\nb\\tc");
    }
}
