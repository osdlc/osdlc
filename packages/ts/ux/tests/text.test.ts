/**
 * stripControls, stripEach, controlPattern, reveal, revealLine, displayWidth and fitWidth
 * on hostile and wide text.
 */
import { describe, expect, test } from 'vitest'

import {
  controlPattern,
  displayWidth,
  fitWidth,
  reveal,
  revealLine,
  stripControls,
  stripEach,
} from '../src/index.ts'

const ESC = '\x1b'
const BEL = '\x07'
const ST = `${ESC}\\`

describe('stripControls', () => {
  test.each<[string, string, string]>([
    ['OSC 52 clipboard write ended by BEL', `a${ESC}]52;c;cm0gLXJmIH4=${BEL}b`, 'ab'],
    ['OSC 52 clipboard write ended by ST', `a${ESC}]52;c;cm0gLXJmIH4=${ST}b`, 'ab'],
    ['OSC 0 window title', `a${ESC}]0;pwned${BEL}b`, 'ab'],
    ['OSC 2 window title ended by ST', `a${ESC}]2;pwned${ST}b`, 'ab'],
    ['OSC 8 hyperlink', `${ESC}]8;;https://x.test${ST}link${ESC}]8;;${ST}`, 'link'],
    ['CSI color', `${ESC}[1;31mred${ESC}[0m`, 'red'],
    ['CSI cursor move and erase', `a${ESC}[2J${ESC}[10;20Hb${ESC}[?1049h`, 'ab'],
    ['DCS string', `a${ESC}Pq#0;2;0;0;0${ST}b`, 'ab'],
    ['APC, PM and SOS strings', `a${ESC}_x${ST}b${ESC}^y${ST}c${ESC}Xz${ST}d`, 'abcd'],
    ['two-character escapes', `a${ESC}cb${ESC}7c${ESC}8d${ESC}=e`, 'abcde'],
    ['an escape with an intermediate', `a${ESC}(Bb${ESC}#8c`, 'abc'],
    ['8-bit CSI', 'a\x9b31mb', 'ab'],
    ['8-bit OSC title ended by 8-bit ST', 'a\x9d0;pwned\x9cb', 'ab'],
    ['8-bit OSC ended by BEL', `a\x9d52;c;eA==${BEL}b`, 'ab'],
    ['8-bit DCS and APC', 'a\x90x\x9cb\x9fy\x9cc', 'abc'],
    ['other C1 controls', 'a\x85b\x8dc\x9ad', 'abcd'],
    ['C0 controls, CR and DEL', 'a\x00b\x08c\x0bd\re\x7ff', 'abcdef'],
    ['tab and newline by default', 'a\tb\nc', 'abc'],
    ['bidi override and isolate', 'a‮b⁦c⁩d‪e', 'abcde'],
    ['bidi marks ALM, LRM and RLM', 'a\u061cb\u200ec\u200fd', 'abcd'],
    ['a lone ESC at the end', `a${ESC}`, 'a'],
    ['ESC ESC', `a${ESC}${ESC}[31mb`, 'ab'],
    ['an unterminated OSC drops the rest', `a${ESC}]52;c;eA==`, 'a'],
    ['an unterminated OSC stops at a line feed', `a${ESC}]0;t\nb${BEL}c`, 'abc'],
    ['an unterminated 8-bit OSC stops at a line feed', 'a\x9dt\nb', 'ab'],
    ['an unterminated CSI', `a${ESC}[31`, 'a'],
    ['an ESC inside OSC starts a new sequence', `a${ESC}]0;t${ESC}[31mb`, 'ab'],
    ['a control byte ends a CSI and is removed', `a${ESC}[3\x07b`, 'ab'],
    ['U+001F ends a CSI and is removed', `a${ESC}[3\x1fb`, 'ab'],
    ['DEL ends a CSI and is removed', `a${ESC}[3\x7fb`, 'ab'],
    ['a character above U+007E ends a CSI and is kept', `a${ESC}[3éb`, 'aéb'],
    ['a space is a CSI intermediate', `a${ESC}[2 qb`, 'ab'],
    ['a ? is a CSI parameter', `a${ESC}[?25lb`, 'ab'],
  ])('removes %s', (_, input, expected) => {
    expect(stripControls(input)).toBe(expected)
  })

  test('keeps text, combining marks, emoji and wide characters', () => {
    const text = 'café é 日本語 👨‍👩‍👧 🇯🇵 ❤️ a‍b'
    expect(stripControls(text)).toBe(text)
  })

  test('keeps newlines and tabs when asked, and still removes CR', () => {
    expect(stripControls('a\r\nb\tc', { newline: true })).toBe('a\nbc')
    expect(stripControls('a\r\nb\tc', { tab: true })).toBe('ab\tc')
    expect(stripControls('a\r\nb\tc', { newline: true, tab: true })).toBe('a\nb\tc')
  })

  test('an unterminated string keeps the line feed it stops at', () => {
    expect(stripControls(`a${ESC}]0;title\nb`, { newline: true })).toBe('a\nb')
    expect(stripControls('a\x9dtitle\nb\x07c', { newline: true })).toBe('a\nbc')
  })

  test('the result has no control character left', () => {
    let all = ''
    for (let c = 0; c < 0xa0; c++) all += String.fromCharCode(c)
    const out = stripControls(`${all}${all}`)
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\x00-\x1f\x7f-\x9f]/)
  })
})

describe('stripEach', () => {
  test.each<[string, string]>([
    ['an unfinished OSC', `${ESC}]`],
    ['an unfinished OSC with text', `${ESC}]0;title`],
    ['an unfinished CSI', `${ESC}[`],
    ['an unfinished 8-bit OSC', '\x9d'],
    ['a lone ESC', ESC],
  ])('%s at the end of a value leaves the text after it', (_, end) => {
    expect(stripEach`cannot remove ${`a${end}`} here: ${`b${end}`}!`).toBe(
      'cannot remove a here: b!',
    )
  })

  test('two values cannot form a sequence together', () => {
    expect(stripEach`${ESC}${'[2J'}`).toBe('[2J')
  })

  test('cleans as stripControls does, by default and with options', () => {
    const value = 'a\r\n\tb'
    expect(stripEach`<${value}>`).toBe('<ab>')
    expect(stripEach({ newline: true })`<${value}>`).toBe('<a\nb>')
    expect(stripEach({ newline: true, tab: true })`<${value}>`).toBe('<a\n\tb>')
    expect(stripEach({})`<${value}>`).toBe('<ab>')
  })

  test('keeps the text of the template, its controls included', () => {
    expect(stripEach`\x1b[31m${`x${ESC}]`}\x1b[39m\n`).toBe('\x1b[31mx\x1b[39m\n')
  })

  test('takes numbers, no values and an empty template', () => {
    expect(stripEach`${2} of ${3}`).toBe('2 of 3')
    expect(stripEach`plain`).toBe('plain')
    expect(stripEach``).toBe('')
  })

  test('keeps template text that holds an invalid escape, as written', () => {
    expect(stripEach`C:\users: ${'x'}`).toBe('C:\\users: x')
  })
})

describe('controlPattern', () => {
  const OPTIONS = [{}, { newline: true }, { tab: true }, { newline: true, tab: true }]

  test.each(OPTIONS)('matches the single characters stripControls removes, %o', (options) => {
    // Every BMP code unit taken alone: an ESC or C1 introducer on its own is
    // one character stripControls drops, so the two must agree on each.
    const pattern = controlPattern(options)
    const differ: number[] = []
    for (let c = 0; c < 0x10000; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue
      const ch = String.fromCharCode(c)
      pattern.lastIndex = 0
      if (pattern.test(ch) !== (stripControls(ch, options) === '')) differ.push(c)
    }
    expect(differ).toEqual([])
  })

  test('is global and matches one character at a time', () => {
    const text = 'a\x1b[31mb\u202ec\r\n'
    expect(text.replace(controlPattern(), '\ufffd')).toBe('a\ufffd[31mb\ufffdc\ufffd\ufffd')
    expect(text.replace(controlPattern({ newline: true }), '')).toBe('a[31mbc\n')
    expect(controlPattern().flags).toBe('g')
  })
})

describe('reveal', () => {
  /** The set the doc names, written out here apart from the source. */
  const hidden = (c: number): boolean =>
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0xad ||
    c === 0x61c ||
    c === 0x115f ||
    c === 0x1160 ||
    c === 0x180e ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x2028 && c <= 0x202e) ||
    (c >= 0x2060 && c <= 0x2064) ||
    (c >= 0x2066 && c <= 0x2069) ||
    c === 0x3164 ||
    c === 0xfeff ||
    c === 0xffa0 ||
    (c >= 0xfff9 && c <= 0xfffb) ||
    (c >= 0xe0000 && c <= 0xe007f)

  test('escapes exactly the hidden characters, line feed and tab excepted', () => {
    const differ: number[] = []
    for (let c = 0; c <= 0xe00ff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue
      if (c > 0xffff && c < 0xe0000) continue
      const ch = String.fromCodePoint(c)
      const escaped = `\\u{${c.toString(16).toUpperCase().padStart(4, '0')}}`
      const shown = hidden(c) && c !== 0x0a && c !== 0x09 ? escaped : ch
      if (reveal(ch) !== shown) differ.push(c)
    }
    expect(differ).toEqual([])
  })

  test('keeps line feeds and tabs, and shows a carriage return', () => {
    expect(reveal('a\tb\r\nc')).toBe('a\tb\\u{000D}\nc')
  })

  test('shows an escape sequence and leaves the rest of it', () => {
    expect(reveal('\x1b[31mred\x1b[0m')).toBe('\\u{001B}[31mred\\u{001B}[0m')
  })

  test('shows the parts of a joined emoji and a tag sequence', () => {
    expect(reveal('\u{1F468}\u200d\u{1F4BB}')).toBe('\u{1F468}\\u{200D}\u{1F4BB}')
    expect(reveal('\u{1F3F4}\u{E0067}\u{E007F}')).toBe('\u{1F3F4}\\u{E0067}\\u{E007F}')
  })

  test('shows the invisible format and filler characters', () => {
    expect(reveal('pass\u00adword')).toBe('pass\\u{00AD}word')
    expect(reveal('a\u180eb\u2061c\u2064d\u3164e\uffa0f\ufff9g\ufffbh')).toBe(
      'a\\u{180E}b\\u{2061}c\\u{2064}d\\u{3164}e\\u{FFA0}f\\u{FFF9}g\\u{FFFB}h',
    )
  })

  test('leaves variation selectors alone, so an emoji still renders', () => {
    expect(reveal('\u2764\ufe0f \u{1F44D}\ufe0e \u8fbb\u{E0100}')).toBe(
      '\u2764\ufe0f \u{1F44D}\ufe0e \u8fbb\u{E0100}',
    )
  })

  test('leaves a backslash as it is', () => {
    expect(reveal('\\u{001B}')).toBe('\\u{001B}')
  })
})

describe('revealLine', () => {
  test('escapes what reveal escapes, and line feeds and tabs', () => {
    const differ: number[] = []
    for (let c = 0; c <= 0xe00ff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue
      if (c > 0xffff && c < 0xe0000) continue
      const ch = String.fromCodePoint(c)
      const expected = c === 0x0a ? '\\n' : c === 0x09 ? '\\t' : c === 0x0d ? '\\r' : reveal(ch)
      if (revealLine(ch) !== expected) differ.push(c)
    }
    expect(differ).toEqual([])
  })

  test('shows a line feed, tab and carriage return as \\n, \\t and \\r', () => {
    expect(revealLine('a\tb\r\nc')).toBe('a\\tb\\r\\nc')
  })

  test('escapes the rest as reveal does', () => {
    const text = 'file\u202etxt.exe\x1b[2J\u2028\ufeff\u{E0041}\x00\x85\u00ad\u3164'
    expect(revealLine(text)).toBe(reveal(text))
    expect(revealLine(text)).toBe(
      'file\\u{202E}txt.exe\\u{001B}[2J\\u{2028}\\u{FEFF}\\u{E0041}\\u{0000}\\u{0085}\\u{00AD}\\u{3164}',
    )
  })
})

describe('displayWidth', () => {
  test.each<[string, string, number]>([
    ['ASCII', 'abc', 3],
    ['empty', '', 0],
    ['CJK', '日本語', 6],
    ['fullwidth Latin', 'ＡＢ', 4],
    ['a combining acute', 'é', 1],
    ['a lone combining mark', '́', 0],
    ['a precomposed letter', 'é', 1],
    ['an emoji', '👍', 2],
    ['a ZWJ family', '👨‍👩‍👧', 2],
    ['a flag', '🇯🇵', 2],
    ['a text symbol with VS16', '❤️', 2],
    ['a zero-width space', 'a​b', 2],
    ['an East Asian ambiguous character', '±', 1],
    ['Hangul', '한국', 4],
    ['a tab counts 0', 'a\tb', 2],
    ['halfwidth katakana with a voiced sound mark', '\uff76\uff9e', 2],
    ['halfwidth katakana with a semi-voiced sound mark', '\uff8a\uff9f', 2],
    ['Thai SARA AM after a consonant', '\u0e01\u0e33', 2],
    ['Thai SARA AM after a tone mark', '\u0e19\u0e49\u0e33', 2],
    ['Lao SARA AM', '\u0e81\u0eb3', 2],
    ['Devanagari with a spacing vowel sign', '\u0915\u093e', 2],
    ['a Devanagari conjunct', '\u0915\u094d\u0937', 2],
    ['a Hindi word with nonspacing marks', '\u0928\u092e\u0938\u094d\u0924\u0947', 4],
    ['a Tamil word', '\u0ba4\u0bae\u0bbf\u0bb4\u0bcd', 4],
    ['a prepended letter', '\u0d4e\u0d15', 2],
    ['a wide character with a sound mark', '\u65e5\uff9e', 3],
    ['a Hangul syllable as jamo', '\u1100\u1161\u11a8', 2],
    ['a Hangul syllable with a trailing jamo', '\uac00\u11a8', 2],
    ['two leading jamo', '\u1100\u1100', 4],
    ['an emoji with a skin tone', '\u{1f44d}\u{1f3fb}', 2],
    ['a text symbol with a skin tone', '\u261d\u{1f3fb}', 2],
    ['a skin tone after a letter', 'a\u{1f3fb}', 3],
    ['a keycap', '1\ufe0f\u20e3', 2],
    ['a text symbol without VS16', '\u2764', 1],
    ['a flag with a ZWJ', '\u{1f3f4}\u200d\u2620\ufe0f', 2],
    ['an emoji with a sound mark', '\u{1f44d}\uff9e', 3],
    ['a conjunct with VS16', '\u0915\u094d\u0915\u094d\u0915\ufe0f', 3],
    ['a sound mark on its own', '\uff9e', 1],
    ['a sound mark after a lone combining mark', '\u0301\uff9e', 1],
    ['a prepended format character before a wide character', '\u0600\u65e5', 3],
    ['a soft hyphen', 'a\u00adb', 3],
    ['two text symbols joined by a ZWJ', '\u26f9\u200d\u2642', 2],
    ['a syllable of extended jamo', '\ua960\ud7b0\ud7cb', 2],
    ['the flag of England', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', 2],
  ])('%s', (_, text, width) => {
    expect(displayWidth(text)).toBe(width)
  })
})

test('displayWidth counts the format characters terminals draw, and no others', () => {
  const drawn: number[] = []
  for (let c = 0; c <= 0x10ffff; c++) {
    const ch = String.fromCodePoint(c)
    if (/\p{Cf}/u.test(ch) && displayWidth(ch) !== 0) drawn.push(c)
  }
  expect(drawn).toEqual([
    0xad, 0x600, 0x601, 0x602, 0x603, 0x604, 0x605, 0x6dd, 0x70f, 0x890, 0x891, 0x8e2, 0x110bd,
    0x110cd,
  ])
})

test('displayWidth measures a very long run of combining marks', () => {
  expect(displayWidth('\u0301'.repeat(5_000_000))).toBe(0)
})

describe('fitWidth', () => {
  test('text that fits is unchanged', () => {
    expect(fitWidth('abc', 3)).toBe('abc')
    expect(fitWidth('abc', 10)).toBe('abc')
  })

  test('cut text ends in an ellipsis inside the width', () => {
    expect(fitWidth('abcdef', 4)).toBe('abc…')
    expect(displayWidth(fitWidth('abcdef', 4))).toBe(4)
  })

  test('a wide character is never split; the spare column stays empty', () => {
    expect(fitWidth('日本語テキスト', 6)).toBe('日本…')
    expect(fitWidth('日本語テキスト', 6, { pad: true })).toBe('日本… ')
    expect(fitWidth('日本語', 5, { ellipsis: '' })).toBe('日本')
  })

  test('a combining mark stays with its letter', () => {
    expect(fitWidth('ééé', 2)).toBe('é…')
  })

  test('a character that joins a cluster and takes a column counts in the width', () => {
    // Letters of two columns each, as a terminal draws them.
    expect(fitWidth('\uff76\uff9e'.repeat(4), 5)).toBe('\uff76\uff9e\uff76\uff9e…')
    expect(fitWidth('\u0915\u094d\u0937'.repeat(4), 4)).toBe('\u0915\u094d\u0937…')
    expect(fitWidth('co\u00adop', 3)).toBe('co…')
    expect(fitWidth('a\u65e5\uff9e', 3)).toBe('a…')
    expect(fitWidth('\u0e01\u0e33', 1)).toBe('…')
    expect(fitWidth('\u0e01\u0e33', 3, { pad: true })).toBe('\u0e01\u0e33 ')
  })

  test('a custom ellipsis, or none', () => {
    expect(fitWidth('abcdef', 5, { ellipsis: '...' })).toBe('ab...')
    expect(fitWidth('abcdef', 3, { ellipsis: '' })).toBe('abc')
  })

  test('an ellipsis wider than the width is dropped', () => {
    expect(fitWidth('abcdef', 2, { ellipsis: '...' })).toBe('ab')
    expect(fitWidth('abc', 0)).toBe('')
  })

  test('pad fills to exactly the width', () => {
    expect(fitWidth('ab', 4, { pad: true })).toBe('ab  ')
    expect(fitWidth('日', 3, { pad: true })).toBe('日 ')
    expect(fitWidth('abcdef', 4, { pad: true })).toBe('abc…')
  })

  test.each([-1, 1.5, Number.NaN, Infinity])('width %s throws a RangeError', (width) => {
    expect(() => fitWidth('abc', width)).toThrow(RangeError)
  })
})
