// Barrel of validation fixtures, in numeric order.
// v01 is the worked sample; the rest are in two parts (01a–11, 12–21b). The declarative
// text-constraint fixtures sit beside their peers here. v27–v28 are the mcVersion 2 parity
// fixtures: description→hint and minContains/maxContains. v29–v38 pin a second H1,
// repeated-section content, frontmatter YAML errors and lines, structure and leaf hints, a
// null-first type union, and code-block values and lines. v39–v40b pin strict order around
// unknown and optional sections. v41–v41c pin `anyOrder` groups. v45–v48 pin the blocks no
// leaf can name: a leaf skips them, text checks read quotes (and footnotes, document-wide
// only), and they carry no anchor. v50–v50a pin `extraBlocks`, v51–v51a `orNone`, v52–v52a leaves selected by `label`.
// v53 pins frontmatter keys that are not strings, and v54 a `^id` in code in a table's last row.
// v55 pins the lines of `forbids` hits, v56 a `^id` in code or a link, and v57–v59 frontmatter with
// no keys, frontmatter lines, and string lengths and formats.
import type { ValidationFixture } from '../../harness.js'
import { partA } from './_part-a.js'
import { partB } from './_part-b.js'
import v01 from './01-single-required-section.js'
import v22 from './22-text-requires-section.js'
import v23 from './23-text-forbids-body-root.js'
import v24 from './24-text-requires-count.js'
import v25 from './25-text-regex.js'
import v26 from './26-in-doc-dead-anchor.js'
import v27 from './27-v2-description-hint.js'
import v28 from './28-v2-min-max-contains.js'
import v29 from './29-second-h1.js'
import v30 from './30-repeated-section-content.js'
import v31 from './31-frontmatter-yaml-error.js'
import v32 from './32-frontmatter-line-after-wrapped-value.js'
import v33 from './33-structure-hints.js'
import v34 from './34-strict-order-and-gap-hints.js'
import v35 from './35-leaf-hints.js'
import v36 from './36-null-first-type-union.js'
import v37 from './37-code-block-value.js'
import v38 from './38-body-text-rule-hint.js'
import v39 from './39-strict-order-unknown-sections.js'
import v39a from './39a-strict-order-unknown-before-gap.js'
import v40 from './40-strict-order-past-absent-optional.js'
import v40a from './40a-strict-order-missing-not-order.js'
import v40b from './40b-strict-order-leading-optional.js'
import v41 from './41-any-order-strict.js'
import v41a from './41a-any-order-recognized-relative.js'
import v41b from './41b-any-order-before-gap.js'
import v41c from './41c-any-order-before-bounded-gap.js'
import v45 from './45-leaf-skips-other-blocks.js'
import v46 from './46-text-forbids-in-quote.js'
import v47 from './47-text-requires-quote-or-footnote.js'
import v47a from './47a-text-requires-footnote-document-wide.js'
import v48 from './48-anchor-after-other-blocks.js'
import v50 from './50-extra-blocks.js'
import v50a from './50a-extra-blocks-anchored.js'
import v51 from './51-list-or-none.js'
import v51a from './51a-table-or-none.js'
import v52 from './52-labelled-lists.js'
import v52a from './52a-labelled-table-and-code.js'
import v53 from './53-frontmatter-keys-and-sizes.js'
import v54 from './54-table-last-row-code.js'
import v55 from './55-text-forbids-real-line.js'
import v56 from './56-anchor-in-code.js'
import v57 from './57-frontmatter-no-keys.js'
import v58 from './58-frontmatter-nested-lines.js'
import v59 from './59-frontmatter-string-checks.js'

export const validationFixtures: ValidationFixture[] = [
  v01,
  ...partA,
  ...partB,
  v22,
  v23,
  v24,
  v25,
  v26,
  v27,
  v28,
  v29,
  v30,
  v31,
  v32,
  v33,
  v34,
  v35,
  v36,
  v37,
  v38,
  v39,
  v39a,
  v40,
  v40a,
  v40b,
  v41,
  v41a,
  v41b,
  v41c,
  v45,
  v46,
  v47,
  v47a,
  v48,
  v50,
  v50a,
  v51,
  v51a,
  v52,
  v52a,
  v53,
  v54,
  v55,
  v56,
  v57,
  v58,
  v59,
]
