---
"@osdlc/ux": patch
---

Fixed: `displayWidth` counted only the first character of a grapheme cluster. A letter joined by a Devanagari, Tamil or other spacing vowel sign, by a conjunct letter, by Thai or Lao SARA AM or by a halfwidth katakana sound mark counted 1 column where terminals draw 2, so `fitWidth` returned lines wider than the width. Every visible character now counts, except that an emoji sequence, or a modern Hangul syllable written as jamo, still takes 2 in all.

These characters counted 0 and now count the columns terminals draw: spacing combining marks (Unicode category Mc; nonspacing and enclosing marks still count 0), the soft hyphen, and the Arabic, Syriac and Kaithi signs written before a number or word.

Fixed: `displayWidth` threw a `RangeError` on a run of millions of combining marks.
