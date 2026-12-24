//! The order JavaScript's `localeCompare` gives folder entries, without ICU.
//!
//! The TypeScript package sorts folder listings, capabilities and hooks with
//! `localeCompare`, which in Node is ICU's root collation (`en-US` and most
//! other locales use it unchanged). This module reproduces that collation for
//! the names a harness folder holds: a name is cut into collation elements,
//! each with three weights, and two names compare by all their primary
//! weights, then all their secondary weights, then all their tertiary ones.
//!
//! - Primary: spaces and punctuation, then other symbols, then currency
//!   signs, then digits, then letters. Latin letters compare with case and
//!   accents ignored; `ß`, `æ` and `œ` count as `ss`, `ae` and `oe`; `ı`,
//!   `ĸ`, `ŋ`, `ŧ` and `þ` are letters of their own after `i`, `q`, `n`, `t`
//!   and `z`. Other scripts follow Latin by code point; hiragana and
//!   katakana share their weights, and Han ideographs come last.
//! - Secondary: accents. A letter's combining marks (after canonical
//!   decomposition, and the strokes of `ø`, `đ`, `ħ` and `ł`) weigh in ICU's
//!   order: acute before grave before breve and so on. Curly quotes differ
//!   from straight ones here, as `ð` from `d`.
//! - Tertiary: lower case before upper case; a compatibility form (`ﬁ`, a
//!   full-width letter, `…`) after the plain one, a superscript after upper
//!   case; small kana before full-size, hiragana before katakana.
//!
//! The tables were written once from Node's `Intl.Collator`, and the order
//! agrees with it on accented Latin, Greek, Cyrillic, kana, emoji and the
//! punctuation file names use. What it does not reproduce: Latin letters
//! with no decomposition beyond the ones named above (most of Latin
//! Extended-B), the few Han ideographs ICU places out of code point order,
//! scripts whose ICU order is not their code point order (ICU puts Georgian
//! before Armenian), unassigned code points, and
//! non-ASCII digits. Two different names that compare equal (the same text in
//! two normal forms) are ordered by UTF-16 code unit, as the TypeScript
//! package orders them.

use std::cmp::Ordering;

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::canonical_combining_class;

use crate::json::utf16_cmp;

/// Spaces, punctuation and symbols, in ICU's order: ASCII, Latin-1, General
/// Punctuation and the basic arrows. Other symbols (emoji, dingbats) follow
/// them by code point. Written once from Node's `Intl.Collator`. Characters
/// that decompose into one of these (a no-break space, `…`) are left out, and
/// so are the curly quotes of [`QUOTES`].
const PUNCT: &str = "\u{9}\u{a}\u{d} ‾_‗-‐‒–—―⁓,;⁏:!‼⁉¡?⁈⁇¿‽.‥…·⁕⁖⁘⁙⁚⁛⁜⁝⁞'‹›\"«»()[]{}⁅⁆‖§¶⁋@*⁎⁑/\\&⁊#%‰‱†‡•‣‧⁃⁌⁍′″‴⁗‵‶‷‸※‿⁔⁀⁐⁁⁂`´^¯¨¸°©®←→↑↓↔↕↖↗↘↙+±÷×<=>¬|¦~⁒⁄";

/// Quotation marks that weigh as the first of their row, told apart by
/// accent in this order.
const QUOTES: [&str; 2] = ["'‘’‚‛", "\"“”„‟"];

/// Currency signs, in ICU's order, after every other symbol.
const CURRENCY: &str = "¤¢$£¥₠₡₢₣₤₥₦₩₪₫€₭₮₯₰₱₲₳₴₵₶₷₸₹₺₻₼₽₾₿⃀₧₨";

/// ICU's secondary weight of each combining mark from U+0300 to U+036F,
/// indexed by `mark - 0x300`: the rank of `a` followed by the mark among all
/// of them, compared by accent. Written once from Node's `Intl.Collator`.
const MARK_RANK: [u8; 0x70] = [
    6, 5, 8, 15, 20, 25, 7, 16, 12, 26, 10, 14, 9, 21, 21, 27, 28, 29, 21, 3, 4, 21, 22, 22, 22,
    22, 21, 30, 22, 22, 22, 22, 22, 31, 32, 33, 34, 35, 36, 18, 19, 22, 22, 22, 22, 37, 38, 22, 39,
    40, 2, 22, 41, 24, 23, 23, 17, 42, 22, 22, 22, 21, 21, 21, 6, 5, 11, 3, 13, 43, 21, 22, 22, 22,
    21, 21, 21, 22, 22, 1, 21, 21, 21, 22, 22, 22, 22, 21, 44, 22, 22, 21, 22, 21, 21, 22, 45, 46,
    22, 47, 50, 52, 54, 57, 48, 49, 51, 53, 55, 56, 58, 59,
];

/// Primary groups, in order.
const G_PUNCT: u8 = 0;
const G_SYMBOL: u8 = 1;
const G_CURRENCY: u8 = 2;
const G_DIGIT: u8 = 3;
const G_LATIN: u8 = 4;
const G_SCRIPT: u8 = 5;
const G_HAN: u8 = 6;

/// Tertiary flags: upper case, a compatibility form (full-width, a
/// ligature), and a superscript or subscript form, which ICU weighs after
/// upper case. Kana use [`T_KATAKANA`] and [`T_FULL_SIZE`] instead of case.
const T_UPPER: u8 = 2;
const T_COMPAT: u8 = 1;
const T_SUPER: u8 = 4;
const T_FULL_SIZE: u8 = 2;
const T_KATAKANA: u8 = 4;

/// The secondary weight that tells `ð` from `d` and `ŀ` from `l`: after every mark up to
/// U+0362, before U+0363. Marks weigh twice their [`MARK_RANK`].
const S_ETH: u32 = 93;
/// The secondary weight of `ß`, `æ` and `œ` against `ss`, `ae` and `oe`:
/// after every mark.
const S_LIGATURE: u32 = 255;

/// One collation element. `primary` is `None` for a combining mark, which
/// weighs only at the secondary level.
#[derive(Clone, Copy)]
struct Element {
    primary: Option<(u8, u32)>,
    secondary: u32,
    tertiary: u8,
}

fn element(group: u8, weight: u32, tertiary: u8) -> Element {
    Element {
        primary: Some((group, weight)),
        secondary: 0,
        tertiary,
    }
}

/// An element with a secondary weight only.
fn accent(secondary: u32) -> Element {
    Element {
        primary: None,
        secondary,
        tertiary: 0,
    }
}

/// A combining mark's element, or `None` when `c` is not a combining mark.
fn mark(c: char) -> Option<Element> {
    let code = c as u32;
    match code {
        0x300..=0x36F => Some(accent(2 * u32::from(MARK_RANK[(code - 0x300) as usize]))),
        _ if canonical_combining_class(c) != 0 => Some(accent(0x1000 + code)),
        _ => None,
    }
}

/// The position of `c` in `table`, if it is there. A byte offset grows with
/// the position, which is all the order needs.
fn rank_in(table: &str, c: char) -> Option<u32> {
    // The tables are a few hundred bytes long.
    #[allow(clippy::cast_possible_truncation)]
    table.find(c).map(|i| i as u32)
}

/// A Latin letter's primary weight: its lower case ASCII base, doubled, plus
/// one for the letters ICU places right after that base.
fn latin(base: char, after: bool) -> u32 {
    (base as u32) * 2 + u32::from(after)
}

/// Characters that weigh nothing: the soft hyphen, zero-width joiners and
/// marks, the combining grapheme joiner, and variation selectors (`\u{FE0F}`
/// after an emoji).
fn is_ignorable(c: char) -> bool {
    matches!(c as u32,
        0xAD | 0x34F | 0x180B..=0x180F | 0x200B..=0x200F | 0x2060..=0x2064
        | 0xFE00..=0xFE0F | 0xFEFF | 0xE0100..=0xE01EF)
}

/// Superscript and subscript letters and digits (`ª`, `²`, `ₙ`).
fn is_super_or_sub(c: char) -> bool {
    matches!(c as u32,
        0xAA | 0xB2 | 0xB3 | 0xB9 | 0xBA | 0x2B0..=0x2B8 | 0x2E0..=0x2E4
        | 0x1D2C..=0x1D6A | 0x2070..=0x209F)
}

/// Small kana and the full-size kana ICU gives their primary weight.
const SMALL_KANA: [(u32, u32); 12] = [
    (0x3041, 0x3042),
    (0x3043, 0x3044),
    (0x3045, 0x3046),
    (0x3047, 0x3048),
    (0x3049, 0x304A),
    (0x3063, 0x3064),
    (0x3083, 0x3084),
    (0x3085, 0x3086),
    (0x3087, 0x3088),
    (0x308E, 0x308F),
    (0x3095, 0x304B),
    (0x3096, 0x3051),
];

/// A kana's element: hiragana and katakana share their primary weight, and
/// small kana weigh as their full-size letters; the tertiary weight orders
/// small hiragana, hiragana, small katakana, katakana.
fn kana(c: char, flag: u8) -> Option<Element> {
    let code = c as u32;
    let (hiragana, katakana) = match code {
        0x3041..=0x3096 => (code, 0),
        0x30A1..=0x30F6 => (code - 0x60, T_KATAKANA),
        _ => return None,
    };
    let (full, size) = SMALL_KANA
        .iter()
        .find(|(small, _)| *small == hiragana)
        .map_or((hiragana, T_FULL_SIZE), |(_, full)| (*full, 0));
    Some(element(G_SCRIPT, full, katakana | size | flag))
}

fn is_han(code: u32) -> bool {
    matches!(code,
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x3FFFF)
}

/// The element of one character after decomposition.
fn simple(c: char, flag: u8) -> Element {
    if let Some(m) = mark(c) {
        return m;
    }
    if let Some(i) = rank_in(PUNCT, c) {
        return element(G_PUNCT, i, flag);
    }
    for row in QUOTES {
        if let Some(j) = row.chars().position(|q| q == c) {
            let first = row.chars().next().unwrap_or(c);
            let mut e = simple(first, flag);
            // A row holds five marks.
            #[allow(clippy::cast_possible_truncation)]
            {
                e.secondary = j as u32;
            }
            return e;
        }
    }
    if let Some(i) = rank_in(CURRENCY, c) {
        return element(G_CURRENCY, i, flag);
    }
    let upper = if c.is_uppercase() { T_UPPER } else { 0 } | flag;
    if let Some(k) = kana(c, flag) {
        return k;
    }
    if c.is_ascii_digit() {
        return element(G_DIGIT, c as u32, flag);
    }
    if c.is_ascii_alphabetic() {
        return element(G_LATIN, latin(c.to_ascii_lowercase(), false), upper);
    }
    if c.is_numeric() {
        return element(G_DIGIT, c as u32, flag);
    }
    if c.is_alphabetic() {
        let lower = c.to_lowercase().next().unwrap_or(c) as u32;
        let group = if is_han(lower) { G_HAN } else { G_SCRIPT };
        return element(group, lower, upper);
    }
    if c.is_whitespace() || c.is_control() {
        return element(G_PUNCT, 0x1_0000 + c as u32, flag);
    }
    element(G_SYMBOL, c as u32, flag)
}

/// The elements of one character, appended to `out`.
fn push_elements(c: char, out: &mut Vec<Element>) {
    let upper = if c.is_uppercase() { T_UPPER } else { 0 };
    let letter = |base: char, tertiary: u8| element(G_LATIN, latin(base, false), tertiary);
    let after = |base: char| element(G_LATIN, latin(base, true), upper);
    let pair = |x: char, y: char, t: u8| [letter(x, t), accent(S_LIGATURE), letter(y, t)];
    match c {
        'ß' => out.extend(pair('s', 's', T_COMPAT)),
        'æ' | 'Æ' => out.extend(pair('a', 'e', upper | T_COMPAT)),
        'œ' | 'Œ' => out.extend(pair('o', 'e', upper | T_COMPAT)),
        'ø' | 'Ø' => out.extend([letter('o', upper)].into_iter().chain(mark('\u{338}'))),
        'đ' | 'Đ' => out.extend([letter('d', upper)].into_iter().chain(mark('\u{335}'))),
        'ħ' | 'Ħ' => out.extend([letter('h', upper)].into_iter().chain(mark('\u{335}'))),
        'ł' | 'Ł' => out.extend([letter('l', upper)].into_iter().chain(mark('\u{335}'))),
        'ð' | 'Ð' => out.extend([letter('d', upper), accent(S_ETH)]),
        'ı' => out.push(after('i')),
        'ŋ' | 'Ŋ' => out.push(after('n')),
        'ŀ' | 'Ŀ' => out.extend([letter('l', upper), accent(S_ETH)]),
        'ĸ' => out.push(after('q')),
        'ŧ' | 'Ŧ' => out.push(after('t')),
        'þ' | 'Þ' => out.push(after('z')),
        _ if is_ignorable(c) => {}
        // Punctuation and symbols weigh as themselves, unless they decompose
        // into other punctuation (`…` is three full stops): `¨` is not a
        // space and a mark, nor `₨` two letters.
        _ if (rank_in(PUNCT, c).is_some() || rank_in(CURRENCY, c).is_some())
            && !std::iter::once(c)
                .nfkd()
                .all(|d| d != c && rank_in(PUNCT, d).is_some()) =>
        {
            out.push(simple(c, 0));
        }
        _ => {
            let canonical: Vec<char> = std::iter::once(c).nfd().collect();
            let compatible: Vec<char> = std::iter::once(c).nfkd().collect();
            let flag = if canonical == compatible {
                0
            } else if is_super_or_sub(c) {
                T_SUPER
            } else {
                T_COMPAT
            };
            for d in compatible {
                let mut e = simple(d, flag);
                if e.primary.is_some() && c.is_uppercase() && kana(d, 0).is_none() {
                    e.tertiary |= T_UPPER;
                }
                out.push(e);
            }
        }
    }
}

fn elements(s: &str) -> Vec<Element> {
    let mut out = Vec::new();
    for c in s.chars() {
        push_elements(c, &mut out);
    }
    out
}

/// Compare two names as JavaScript's `localeCompare` does under ICU's root
/// collation, within the limits the module docs list.
pub(crate) fn locale_cmp(a: &str, b: &str) -> Ordering {
    let (x, y) = (elements(a), elements(b));
    let primary = |e: &[Element]| e.iter().filter_map(|e| e.primary).collect::<Vec<_>>();
    let secondary = |e: &[Element]| e.iter().map(|e| e.secondary).collect::<Vec<_>>();
    let tertiary = |e: &[Element]| e.iter().map(|e| e.tertiary).collect::<Vec<_>>();
    primary(&x)
        .cmp(&primary(&y))
        .then_with(|| secondary(&x).cmp(&secondary(&y)))
        .then_with(|| tertiary(&x).cmp(&tertiary(&y)))
        .then_with(|| utf16_cmp(a, b))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted(names: &[&'static str]) -> Vec<&'static str> {
        let mut out = names.to_vec();
        out.sort_by(|a, b| locale_cmp(a, b));
        out
    }

    #[test]
    fn ascii_punctuation_digits_then_letters() {
        assert_eq!(
            sorted(&["b", "B", "a", "_x", "1", "a-b", "ab", "Zed", "z"]),
            ["_x", "1", "a", "a-b", "ab", "b", "B", "z", "Zed"]
        );
    }

    /// Both decompose to one ideograph. By code point U+FA30 comes first, by
    /// UTF-16 code unit U+2F805.
    #[test]
    fn equal_names_are_ordered_by_utf16_code_unit() {
        assert_eq!(locale_cmp("\u{2F805}", "\u{FA30}"), Ordering::Less);
        assert_eq!(locale_cmp("e\u{301}", "\u{e9}"), Ordering::Less);
        assert_eq!(locale_cmp("a", "a"), Ordering::Equal);
    }

    /// The order Node's `localeCompare` (ICU 78) gives these names.
    #[test]
    fn matches_icu_for_accents_case_and_scripts() {
        let icu = [
            "©",
            "🎉",
            "€",
            "½",
            "2",
            "²",
            "a",
            "Ａ",
            "ä",
            "a1",
            "a10",
            "a2",
            "ad",
            "ae",
            "æ",
            "af",
            "angstrom",
            "Ångström",
            "c",
            "ç",
            "cafe",
            "café",
            "Café",
            "cafés",
            "cafF",
            "cz",
            "d",
            "đ",
            "ð",
            "e",
            "E",
            "é",
            "É",
            "è",
            "ê",
            "ë",
            "ẽ",
            "e-x",
            "é-x",
            "ex",
            "ēx",
            "f",
            "fi",
            "ﬁ",
            "fj",
            "i",
            "İ",
            "ij",
            "ĳ",
            "ı",
            "j",
            "l",
            "ł",
            "ŀ",
            "lz",
            "n",
            "ñ",
            "naive",
            "naïve",
            "nz",
            "ŋ",
            "o",
            "ö",
            "ø",
            "oe",
            "œ",
            "p",
            "resume",
            "résumé",
            "resumf",
            "sr",
            "ss",
            "ß",
            "st",
            "th",
            "uber",
            "Uber",
            "über",
            "ubes",
            "x y",
            "x_y",
            "x-y",
            "x.y",
            "x~y",
            "x$y",
            "xy",
            "z",
            "zebra",
            "Zürich",
            "þ",
            "α",
            "ω",
            "Ω",
            "ж",
            "я",
            "中文",
            "日本",
        ];
        let mut shuffled = icu.to_vec();
        shuffled.reverse();
        assert_eq!(sorted(&shuffled), icu);
    }
}
