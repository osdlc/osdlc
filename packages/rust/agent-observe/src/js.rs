//! What JavaScript does that Rust's standard library does differently, written
//! out once so every module reads text and numbers the way the TypeScript twin
//! does: its whitespace, `String.prototype.trim`, `Number(text)`, `Date.parse`
//! and `Date.prototype.toISOString`, and serde helpers for the shapes its
//! schemas accept.

use serde::{Deserialize, Deserializer, Serialize};

/// The characters JavaScript's `\s` and `trim` treat as whitespace: the
/// WhiteSpace and LineTerminator sets. Rust's `char::is_whitespace` differs:
/// it has U+0085 and lacks U+FEFF.
pub(crate) fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// The body of a regex character class that matches what JavaScript's `\s`
/// matches, to put inside `[...]` or `[^...]`.
pub(crate) const WS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// `text.trim()` as JavaScript trims.
pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// The length of `text` in UTF-16 code units, JavaScript's `length`.
pub(crate) fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// `Number(text)` for a string, as JavaScript converts it: trimmed, empty is
/// 0, `0x`/`0o`/`0b` prefixes, a decimal with an optional sign and exponent,
/// `Infinity`; anything else is NaN.
pub(crate) fn js_number(text: &str) -> f64 {
    let t = js_trim(text);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(digits) = t.strip_prefix(prefix) {
            if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
                return f64::NAN;
            }
            return digits.chars().fold(0.0, |n, c| {
                n * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0))
            });
        }
    }
    let unsigned = t.strip_prefix(['+', '-']).unwrap_or(t);
    if unsigned == "Infinity" {
        return if t.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    // Rust also reads `inf`, `nan` and `infinity`, which JavaScript does not.
    let decimal = unsigned
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-'));
    if !decimal || !unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.') {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// `Date.parse(text)` for the forms this package writes and reads: an RFC 3339
/// instant with an offset (`2026-10-09T09:00:00Z`, with or without a
/// fraction), or a bare date (`2026-10-09`, UTC midnight). `None` stands for
/// JavaScript's NaN. Unlike `Date.parse`, a date and time with no offset,
/// which JavaScript reads in the local zone, is `None`.
pub(crate) fn parse_instant_ms(text: &str) -> Option<i64> {
    if let Ok(ts) = text.parse::<jiff::Timestamp>() {
        return Some(ts.as_millisecond());
    }
    if text.len() == 10
        && let Ok(date) = text.parse::<jiff::civil::Date>()
    {
        return date
            .to_zoned(jiff::tz::TimeZone::UTC)
            .ok()
            .map(|z| z.timestamp().as_millisecond());
    }
    None
}

/// `new Date(ms).toISOString()`: UTC with milliseconds, `2026-10-09T10:00:00.000Z`.
/// `None` when `ms` is outside the range a date can hold.
pub(crate) fn iso_ms(ms: i64) -> Option<String> {
    let ts = jiff::Timestamp::from_millisecond(ms).ok()?;
    let z = ts.to_zoned(jiff::tz::TimeZone::UTC);
    let year = z.year();
    let year = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else if year < 0 {
        format!("-{:06}", -i32::from(year))
    } else {
        format!("+{year:06}")
    };
    Some(format!(
        "{year}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        z.month(),
        z.day(),
        z.hour(),
        z.minute(),
        z.second(),
        z.millisecond()
    ))
}

/// `String(n)` for a finite number, as JavaScript writes it in JSON: the
/// shortest digits that read back as `n` (of several, the closest to `n`, and
/// of two as close, the one that ends in an even digit), an integral value with no fraction
/// (`12`, where serde writes `12.0`), fixed notation from 1e-6 to below 1e21
/// and an exponent with its sign outside that (`1e+21`, `1e-7`).
pub(crate) fn js_number_text(n: f64) -> String {
    if n == 0.0 {
        return "0".to_string();
    }
    // `{:e}` gives the fewest digits that read back as `n` (`1.2345e2`), though
    // not always the closest: 2^-25 is `2.9802322387695313e-8` there and ends in
    // 12 in JavaScript. Rounding `n` to that many digits gives the closest. For
    // some powers of two it reads back as another number, and there `{:e}` has
    // the closest one that does not.
    let shortest = format!("{:e}", n.abs());
    let digit_count = shortest
        .bytes()
        .take_while(|&b| b != b'e')
        .filter(u8::is_ascii_digit)
        .count();
    let rounded = format!("{:.*e}", digit_count.saturating_sub(1), n.abs());
    let sci = if rounded.parse() == Ok(n.abs()) {
        rounded
    } else {
        shortest
    };
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let k = i64::try_from(digits.len()).unwrap_or(i64::MAX);
    let n_pos = exp.parse::<i64>().unwrap_or(0) + 1;
    let sign = if n < 0.0 { "-" } else { "" };
    let zeros = |count: i64| "0".repeat(usize::try_from(count).unwrap_or(0));
    let body = if k <= n_pos && n_pos <= 21 {
        format!("{digits}{}", zeros(n_pos - k))
    } else if 0 < n_pos && n_pos <= 21 {
        let (int, frac) = digits.split_at(usize::try_from(n_pos).unwrap_or(0));
        format!("{int}.{frac}")
    } else if -6 < n_pos && n_pos <= 0 {
        format!("0.{}{digits}", zeros(-n_pos))
    } else {
        let e = n_pos - 1;
        let e_sign = if e < 0 { '-' } else { '+' };
        let (first, rest) = digits.split_at(1);
        if rest.is_empty() {
            format!("{first}e{e_sign}{}", e.abs())
        } else {
            format!("{first}.{rest}e{e_sign}{}", e.abs())
        }
    };
    format!("{sign}{body}")
}

/// A serde_json formatter that writes what `JSON.stringify` writes: numbers
/// as [`js_number_text`], and with `pretty`, the layout of
/// `JSON.stringify(value, null, 2)`.
struct JsFormatter {
    pretty: bool,
    indent: usize,
    has_value: bool,
}

impl JsFormatter {
    fn newline_indent<W: ?Sized + std::io::Write>(
        &self,
        w: &mut W,
        first: bool,
    ) -> std::io::Result<()> {
        w.write_all(if first { b"\n" } else { b",\n" })?;
        for _ in 0..self.indent {
            w.write_all(b"  ")?;
        }
        Ok(())
    }

    fn close<W: ?Sized + std::io::Write>(
        &mut self,
        w: &mut W,
        bracket: &[u8],
    ) -> std::io::Result<()> {
        if self.pretty {
            self.indent -= 1;
            if self.has_value {
                w.write_all(b"\n")?;
                for _ in 0..self.indent {
                    w.write_all(b"  ")?;
                }
            }
        }
        w.write_all(bracket)
    }
}

impl serde_json::ser::Formatter for JsFormatter {
    fn write_f64<W: ?Sized + std::io::Write>(
        &mut self,
        w: &mut W,
        value: f64,
    ) -> std::io::Result<()> {
        w.write_all(js_number_text(value).as_bytes())
    }

    fn write_f32<W: ?Sized + std::io::Write>(
        &mut self,
        w: &mut W,
        value: f32,
    ) -> std::io::Result<()> {
        self.write_f64(w, f64::from(value))
    }

    fn begin_array<W: ?Sized + std::io::Write>(&mut self, w: &mut W) -> std::io::Result<()> {
        self.indent += 1;
        self.has_value = false;
        w.write_all(b"[")
    }

    fn end_array<W: ?Sized + std::io::Write>(&mut self, w: &mut W) -> std::io::Result<()> {
        self.close(w, b"]")
    }

    fn begin_array_value<W: ?Sized + std::io::Write>(
        &mut self,
        w: &mut W,
        first: bool,
    ) -> std::io::Result<()> {
        if self.pretty {
            self.newline_indent(w, first)
        } else if first {
            Ok(())
        } else {
            w.write_all(b",")
        }
    }

    fn end_array_value<W: ?Sized + std::io::Write>(&mut self, _w: &mut W) -> std::io::Result<()> {
        self.has_value = true;
        Ok(())
    }

    fn begin_object<W: ?Sized + std::io::Write>(&mut self, w: &mut W) -> std::io::Result<()> {
        self.indent += 1;
        self.has_value = false;
        w.write_all(b"{")
    }

    fn end_object<W: ?Sized + std::io::Write>(&mut self, w: &mut W) -> std::io::Result<()> {
        self.close(w, b"}")
    }

    fn begin_object_key<W: ?Sized + std::io::Write>(
        &mut self,
        w: &mut W,
        first: bool,
    ) -> std::io::Result<()> {
        if self.pretty {
            self.newline_indent(w, first)
        } else if first {
            Ok(())
        } else {
            w.write_all(b",")
        }
    }

    fn begin_object_value<W: ?Sized + std::io::Write>(&mut self, w: &mut W) -> std::io::Result<()> {
        w.write_all(if self.pretty { b": " } else { b":" })
    }

    fn end_object_value<W: ?Sized + std::io::Write>(&mut self, _w: &mut W) -> std::io::Result<()> {
        self.has_value = true;
        Ok(())
    }
}

fn write_json<T: Serialize + ?Sized>(value: &T, pretty: bool) -> serde_json::Result<String> {
    let mut out = Vec::new();
    let formatter = JsFormatter {
        pretty,
        indent: 0,
        has_value: false,
    };
    let mut ser = serde_json::Serializer::with_formatter(&mut out, formatter);
    value.serialize(&mut ser)?;
    // serde_json writes only UTF-8.
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// `JSON.stringify(value)`, byte for byte for the values this crate writes.
pub(crate) fn to_json<T: Serialize + ?Sized>(value: &T) -> serde_json::Result<String> {
    write_json(value, false)
}

/// `JSON.stringify(value, null, 2)`.
pub(crate) fn to_json_pretty<T: Serialize + ?Sized>(value: &T) -> serde_json::Result<String> {
    write_json(value, true)
}

/// Serde helpers for the shapes the TypeScript twin's schemas accept.
pub(crate) mod de {
    use super::{Deserialize, Deserializer};

    /// A nullable field that must be present (`z.string().nullable()`): a
    /// missing key fails, where serde's default reads it as `None`.
    pub(crate) fn required<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Option::<T>::deserialize(d)
    }

    /// An optional field that may not be `null` (`z.string().optional()`):
    /// use with `#[serde(default)]`.
    pub(crate) fn some<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        T::deserialize(d).map(Some)
    }

    /// An optional field that may be `null` (`.nullable().optional()`): absent
    /// is `None`, `null` is `Some(None)`. Use with `#[serde(default)]`.
    #[allow(
        clippy::option_option,
        reason = "absent and null are different on the wire"
    )]
    pub(crate) fn some_nullable<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Option::<T>::deserialize(d).map(Some)
    }

    /// A JavaScript safe integer (`z.number().int()`): an integer, or a float
    /// with no fraction (`5.0`), within ±(2^53 - 1).
    pub(crate) fn int<'de, D: Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
        let n = serde_json::Number::deserialize(d)?;
        js_int(&n).ok_or_else(|| serde::de::Error::custom(format!("{n} is not an integer")))
    }

    /// [`int`], nullable and required.
    pub(crate) fn int_required<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
        match Option::<serde_json::Number>::deserialize(d)? {
            None => Ok(None),
            Some(n) => js_int(&n)
                .map(Some)
                .ok_or_else(|| serde::de::Error::custom(format!("{n} is not an integer"))),
        }
    }

    /// [`int`], optional (absent is `None`) and not nullable. Use with
    /// `#[serde(default)]`.
    pub(crate) fn int_some<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
        int(d).map(Some)
    }

    /// [`int`], nullable, absent read as `null` (`.nullable().default(null)`).
    /// Use with `#[serde(default)]`.
    pub(crate) fn int_nullable<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
        int_required(d)
    }

    fn js_int(n: &serde_json::Number) -> Option<i64> {
        const MAX: i64 = 9_007_199_254_740_991;
        if let Some(i) = n.as_i64() {
            return (-MAX..=MAX).contains(&i).then_some(i);
        }
        let f = n.as_f64()?;
        if f.fract() != 0.0 || f.abs() > 9_007_199_254_740_991.0 {
            return None;
        }
        #[allow(clippy::cast_possible_truncation, reason = "integral and within 2^53")]
        Some(f as i64)
    }

    /// A JavaScript number, nullable and required (`z.number().nullable()`).
    pub(crate) fn number_required<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<f64>, D::Error> {
        Option::<serde_json::Number>::deserialize(d)?
            .map(|n| {
                n.as_f64()
                    .ok_or_else(|| serde::de::Error::custom("not a number"))
            })
            .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_reads_text_as_javascript_does() {
        assert!((js_number(" 100 ") - 100.0).abs() < f64::EPSILON);
        assert!(js_number("").abs() < f64::EPSILON);
        assert!((js_number("0x64") - 100.0).abs() < f64::EPSILON);
        assert!((js_number("1e2") - 100.0).abs() < f64::EPSILON);
        assert!(js_number("inf").is_nan());
        assert!(js_number("12abc").is_nan());
        assert!(js_number("-Infinity").is_infinite());
    }

    #[test]
    fn instants_parse_and_format_as_date_does() {
        let ms = parse_instant_ms("2026-10-09T09:00:00Z").unwrap();
        assert_eq!(iso_ms(ms).unwrap(), "2026-10-09T09:00:00.000Z");
        assert_eq!(
            parse_instant_ms("2026-10-09T09:00:00.000+02:00"),
            Some(ms - 2 * 3_600_000)
        );
        assert_eq!(parse_instant_ms("2026-10-09"), Some(ms - 9 * 3_600_000));
        assert_eq!(parse_instant_ms("garbage"), None);
    }

    #[test]
    fn numbers_print_as_javascript_prints_them() {
        let cases = [
            (12.0, "12"),
            (-0.0, "0"),
            (0.5, "0.5"),
            (123.456, "123.456"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1.5e-7, "1.5e-7"),
            (0.000_001, "0.000001"),
            (-2.5e30, "-2.5e+30"),
        ];
        for (n, text) in cases {
            assert_eq!(js_number_text(n), text);
        }
        for exponent in 1..=2046_u64 {
            let power = f64::from_bits(exponent << 52);
            assert_eq!(js_number_text(power).parse(), Ok(power));
        }
        let value = serde_json::json!({"a": [1.0, {"b": 2.5}], "c": {}, "d": []});
        assert_eq!(
            to_json(&value).unwrap(),
            r#"{"a":[1,{"b":2.5}],"c":{},"d":[]}"#
        );
        assert_eq!(
            to_json_pretty(&value).unwrap(),
            "{\n  \"a\": [\n    1,\n    {\n      \"b\": 2.5\n    }\n  ],\n  \"c\": {},\n  \"d\": []\n}"
        );
    }

    #[test]
    fn trim_is_javascript_trim() {
        assert_eq!(js_trim("\u{feff} a \n"), "a");
        assert_eq!(js_trim("\u{85}a"), "\u{85}a");
    }
}
