# markdown-tags

Inline `#tag` lexing for Markdown note bodies, in three dialects: `obsidian`
(the default; Obsidian's rule, with code, link destinations and reference
definitions blanked first), `unicode` (every Unicode alphabetic character and
number, and code is scanned) and `ascii` (ASCII names, code blanked, a tag may follow
`(`). Each dialect's rule is stated in the Rust crate's docs.

| Implementation | Language | Directory |
|---|---|---|
| `markdown-tags` (reference) | Rust | `packages/rust/markdown-tags` |
| `@osdlc/markdown-tags` | TypeScript | `packages/ts/markdown-tags` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Tags come back without the `#`, in the order they appear and
not deduplicated. Write a new case's `input` by hand, then run

```sh
cd packages/rust
cargo run -p markdown-tags --example markdown-tags-conformance-write
```

to write its `expect`. Never write that by hand, except in `renderer_only`.

## Sections

- `inline_tags`: the tags found in a body under all three dialects. Both
  implementations run every case, and check that `extract_both` /
  `extractBoth` agrees with the `unicode` and `ascii` answers.
- `tag_at`: the tag at an offset under one dialect, by the character rule
  alone, with no code or link blanking. Offsets are UTF-8 bytes; the
  TypeScript runner converts to its UTF-16 index, and an offset off a
  character boundary or past the end gives null.
- `renderer_only`: the tags a renderer shows where it reads the syntax tree
  and a source scan cannot match it: markup right before a `#`
  (`**bold**#tag`), a decoded entity (`a&nbsp;#tag`), and link text. Neither
  library runs this section; a renderer does (`@osdlc/markdown-render` reads
  it). Its `expect` values are the renderer's, so the generator keeps them as
  written.

## Notes on cases

Why a case is there, where its name does not say it:

- `adjacent_tags`: One space between tags: a regex that consumes the space before a # loses every second tag.
- `digits_then_slash`: A slash is not a number, so it meets Obsidian's rule alone.
- `combining_marks`: The vowel signs are marks, not letters, but they are Alphabetic, so the tag is whole.
- `superscript_and_fraction`: ² and ½ are numbers (No), so they do not meet Obsidian's rule.
- `roman_numeral`: Ⅻ is a number (Nl) and also Alphabetic, so it meets Obsidian's rule.
- `next_line_before_hash`: U+0085 is White_Space but not JavaScript's \s.
- `byte_order_mark_before_hash`: U+FEFF is JavaScript's \s but not White_Space.
- `code_span_touching_the_hash`: No whitespace before the #, so no dialect needs the code blanked to skip it.
- `hash_after_a_code_span`: Blanking turns the span into spaces, so the # follows whitespace. The renderer agrees: the # starts a text node.
- `bold_then_hash`: The renderer scans each text node, and #tag starts one. A source scan sees the * before the #.
- `link_text`: The renderer never tags link text: the tag's <a> would sit inside the link's <a>. A source scan finds tag.
- `link_text_in_emphasis`: The renderer skips the whole link subtree, not only its direct text.
- `strikethrough_then_hash`: Like bold_then_hash: #tag starts a text node in the renderer. Every source scan finds nothing, because ~ comes before the #.
- `entity_space_before_hash`: The renderer decodes &nbsp; to U+00A0, which is whitespace. Every source scan finds nothing, because ; comes before the #.
- `link_destination`: A link destination is not text. obsidian blanks it, as the renderer reads it. The ( opens a tag for ascii, which finds section.
- `image_destination`: As link_destination.
- `reference_definition`: A reference definition is not text. obsidian blanks it, as the renderer reads it. The # follows a space, so unicode and ascii find def.
- `destination_with_title`: A link title is not text either, so obsidian blanks it with the destination.
- `destination_with_nested_parens`: A destination may hold balanced parentheses.
- `unclosed_destination`: No ) closes it, so it is not a link and the renderer reads it as text.
- `destination_inside_an_unclosed_destination`: The outer ( never closes, so only the inner link has a destination.
- `bracket_without_link_text`: No [ opens link text, so ](...) is not a destination.
- `escaped_bracket`: An escaped [ opens no link text.
- `destination_across_a_blank_line`: A blank line ends the paragraph, so the ( is never closed.
- `footnote_definition`: A footnote's text is rendered, so obsidian does not blank it.
- `definition_after_a_heading`: A heading is not a paragraph, so a definition may follow it directly.
- `definition_after_an_indented_heading`: A heading may be indented up to three spaces.
- `hash_line_is_not_a_heading`: No space follows the #, so the line is a paragraph and the definition cannot interrupt it.
- `definition_after_a_blank_line_crlf`: As a definition after a blank line, with CRLF line endings.
- `destination_across_a_blank_line_crlf`: As destination_across_a_blank_line, with CRLF line endings.
- `escape_before_a_blank_line`: A backslash before a newline escapes nothing, so the blank line still ends the paragraph and the ( is never closed.
- `escape_before_a_blank_line_crlf`: As escape_before_a_blank_line, with CRLF line endings.
- `destination_after_an_escaped_line_break`: The hard line break does not end the paragraph, so the link is whole.
- `link_text_over_a_line_of_code`: The middle line is blank once its code is blanked, but it is text, so the link is whole.
- `link_text_over_a_line_of_code_crlf`: As link_text_over_a_line_of_code, with CRLF line endings.
- `fence_inside_an_open_bracket`: A fence does end the paragraph, so the [ is never closed.
- `definition_label_of_an_escape`: An escaped character is a label.
- `definition_label_of_code`: Code is a label, though it is blanked before the definition is read.
- `definition_label_of_a_no_break_space`: A label needs one character other than a space, a tab or a line ending, and U+00A0 is one.
- `definition_label_of_spaces`: As above, and spaces alone are none, so the line is text.
- `definition_after_a_line_of_code`: A line of only a code span is paragraph text, and a definition cannot interrupt a paragraph.
- `definition_after_a_line_of_two_code_spans`: As definition_after_a_line_of_code.
- `definition_after_a_fence`: Block code is not a paragraph, so a definition may follow it directly.
- `definition_after_indented_code`: As definition_after_a_fence.
- `definition_after_a_no_break_space_line`: A blank line holds only spaces and tabs, so this one is paragraph text.
- `definition_after_a_setext_heading`: As definition_after_a_heading.
- `definition_after_a_dashed_setext_heading`: One - is enough for an underline.
- `definition_after_a_setext_heading_crlf`: As definition_after_a_setext_heading, with CRLF line endings.
- `equals_line_is_not_a_heading`: With no text above it, a line of = is a paragraph.
- `definition_after_a_thematic_break`: A thematic break is not a paragraph, so a definition may follow it directly.
- `two_marks_are_not_a_thematic_break`: A thematic break takes three marks, so this line is text.
- `code_before_a_label_is_not_a_definition`: The code is blanked to spaces, which are not the line's indentation.
- `code_right_after_the_hash_is_not_a_heading`: As above: no space follows the # in the source.
- `code_after_equals_is_not_an_underline`: As above: the line holds more than =.
- `bracket_inside_a_code_span_opens_no_label`: The code span runs over the line break and holds the [.
- `code_line_in_a_fence_that_a_list_item_ends`: The line is block code, so it ends the paragraph as the fence does.
- `definition_after_an_indented_line_of_code`: Four spaces in a paragraph are no indented code, so the line is paragraph text.
- `link_text_over_a_line_of_math`: Math on a line of its own is text too.
- `link_text_over_an_autolink`: As link_text_over_a_line_of_math.
- `definition_label_ends_inside_code`: A label is read before code, so the first ] ends it and no : follows.
- `definition_after_dashes_under_text`: Three dashes under text are an underline.
- `definition_after_a_break_of_underscores`: As definition_after_a_thematic_break.
- `dashes_under_a_list_item`: They are text of the item's paragraph, so the definition cannot interrupt it.
- `equals_under_a_block_quote`: As dashes_under_a_list_item: an underline cannot be a lazy continuation line.
- `equals_after_a_lazy_line`: As equals_under_a_block_quote.
- `equals_after_an_item_s_second_paragraph`: As equals_under_a_block_quote: the indented text is in the list item.
- `equals_after_a_comment`: The comment is an HTML block, not text, so the = starts a paragraph.
- `dashes_after_a_table_row`: They are a row of the table or text, not an underline.
- `escaped_backslash_before_a_blank_line`: The first backslash escapes the second, and the blank line ends the paragraph.
- `definition_inside_a_paragraph`: A reference definition cannot interrupt a paragraph, so this line is text.
