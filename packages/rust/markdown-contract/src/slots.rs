//! The slot resolver: which declared slot each section fills and which block each leaf
//! reads, ported from the TS
//! `slots.ts`. The structure plane ([`crate::structure`]) and the content plane
//! ([`crate::content`]) both read the grammar through it, so they agree on the same
//! document, and the TS package decides the same.
//!
//! - [`slots_of`]: a level's `section` and `oneOf` slots, in declared order, gaps left
//!   out and `optional(...)` unwrapped. Each member of an `anyOrder` group is a slot of
//!   its own, all at the group's spec index.
//! - [`bind_slots`]: each section at a level and the slot it matches. A section matches
//!   the first slot that names it. It fills that slot when the slot is repeatable, or
//!   when it is the first section to match the slot (by any of the slot's spellings). A
//!   later one is a duplicate, which the structure plane reports.
//!
//! - [`bind_leaves`]: each leaf of a section's content and the block it reads, once per
//!   section, for both planes. A leaf with a label reads the block after the paragraph
//!   that starts with the label ([`label_rest`]), or the rest of that paragraph when the
//!   answer is on the same line; any other leaf reads [`SectionNode::block_index_for`],
//!   the block whose `^anchor` is a named leaf's record key, else the section's first block
//!   of a leaf kind. The binding also says whether the block is a paragraph that the leaf's
//!   `or_none` accepts.
//! - [`extra_blocks`]: the blocks no leaf reads, which `extraBlocks: error` reports; a
//!   label paragraph counts as read by its leaf.

use std::collections::HashSet;

use crate::contract::{LeafSpec, SectionContent, SectionOpts, Spec};
use crate::tree::{BlockKind, BlockNode, SectionNode};

/// A declared section/oneOf slot, or a member of an `anyOrder` group, after
/// `optional(...)` is unwrapped.
pub(crate) struct Slot<'a> {
    /// index into the level's `specs` array (the gap-bearing one); the members of one
    /// `anyOrder` group share the group's index
    pub(crate) spec_idx: usize,
    /// the admissible heading spellings (alias set for oneOf / alias sections)
    pub(crate) names: &'a [String],
    pub(crate) optional: bool,
    pub(crate) repeatable: bool,
    pub(crate) min: Option<usize>,
    pub(crate) max: Option<usize>,
    pub(crate) opts: Option<&'a SectionOpts>,
    /// the slot is a member of an `anyOrder` group
    pub(crate) grouped: bool,
    /// the `description` of the slot's `anyOrder` group, if any
    pub(crate) group_description: Option<&'a str>,
}

impl<'a> Slot<'a> {
    pub(crate) fn admits(&self, name: &str) -> bool {
        self.names.iter().any(|n| n == name)
    }

    pub(crate) fn label(&self) -> String {
        self.names.join("’ / ‘")
    }

    /// The slot's effective hint: its node `description`, else its group's, else the
    /// enclosing level's.
    pub(crate) fn hint<'h>(&self, level: Option<&'h str>) -> Option<&'h str>
    where
        'a: 'h,
    {
        self.opts
            .and_then(|o| o.description.as_deref())
            .or(self.group_description)
            .or(level)
    }
}

fn make_slot<'a>(
    spec_idx: usize,
    names: &'a [String],
    optional: bool,
    opts: Option<&'a SectionOpts>,
) -> Slot<'a> {
    Slot {
        spec_idx,
        names,
        optional: optional || opts.is_some_and(|o| o.optional),
        repeatable: opts.is_some_and(|o| o.repeatable),
        min: opts.and_then(|o| o.min),
        max: opts.and_then(|o| o.max),
        opts,
        grouped: false,
        group_description: None,
    }
}

/// Project the declared `Spec[]` into the ordered list of section/oneOf slots and
/// `anyOrder` members (gaps excluded). An `optional(...)` around a group makes every
/// member optional.
pub(crate) fn slots_of(specs: &[Spec]) -> Vec<Slot<'_>> {
    let mut slots = Vec::new();
    for (spec_idx, spec) in specs.iter().enumerate() {
        let (inner, optional) = spec.unwrap_optional();
        match inner {
            Spec::Section(s) => {
                slots.push(make_slot(spec_idx, &s.names, optional, s.opts.as_ref()))
            }
            Spec::OneOf(o) => slots.push(make_slot(spec_idx, &o.names, optional, o.opts.as_ref())),
            Spec::AnyOrder(group) => {
                for m in &group.members {
                    slots.push(Slot {
                        grouped: true,
                        group_description: group.description.as_deref(),
                        ..make_slot(
                            spec_idx,
                            &m.section.names,
                            optional || m.optional,
                            m.section.opts.as_ref(),
                        )
                    });
                }
            }
            _ => {}
        }
    }
    slots
}

/// The index of the first slot whose name set contains `name`, or `None` (unknown).
pub(crate) fn slot_for(slots: &[Slot<'_>], name: &str) -> Option<usize> {
    slots.iter().position(|s| s.admits(name))
}

/// A doc section paired with the declared slot it matches.
pub(crate) struct SlotBinding<'a> {
    pub(crate) node: &'a SectionNode,
    /// index into the level's slots, or `None` when the section matches no declared slot
    pub(crate) slot_idx: Option<usize>,
    /// The section fills its slot: the slot is repeatable, or this is the first section
    /// to match it. False for an unknown section and for a duplicate of a filled slot.
    pub(crate) fills: bool,
}

/// Bind each section in `nodes` to its slot, in document order, as the module docs say.
pub(crate) fn bind_slots<'a>(nodes: &'a [SectionNode], slots: &[Slot<'_>]) -> Vec<SlotBinding<'a>> {
    let mut filled = HashSet::new();
    nodes
        .iter()
        .map(|node| {
            let slot_idx = slot_for(slots, &node.name);
            let fills = slot_idx.is_some_and(|i| slots[i].repeatable || !filled.contains(&i));
            if let Some(i) = slot_idx {
                filled.insert(i);
            }
            SlotBinding {
                node,
                slot_idx,
                fills,
            }
        })
        .collect()
}

/// Each leaf of `content` with its record key, `None` for a single leaf.
pub(crate) fn content_leaves(content: &SectionContent) -> Vec<(Option<&str>, &LeafSpec)> {
    match content {
        SectionContent::Single(leaf) => vec![(None, leaf)],
        SectionContent::Anchored(entries) => entries
            .iter()
            .map(|(key, leaf)| (Some(key.as_str()), leaf))
            .collect(),
    }
}

/// One content leaf of a section and the block it reads, as [`bind_leaves`] finds it.
pub(crate) struct LeafBinding<'a, 'c> {
    /// the leaf's record key, `None` for a single leaf
    pub(crate) key: Option<&'c str>,
    pub(crate) leaf: &'c LeafSpec,
    /// the section's block the leaf reads
    section_block: Option<&'a BlockNode>,
    /// an answer on the label paragraph's own line, which the leaf reads instead: a
    /// paragraph at the label paragraph's position that is not one of the section's blocks
    inline_answer: Option<BlockNode>,
    /// the paragraph that starts with the leaf's label, or `None` when the leaf has no label
    /// or the section has no such paragraph
    pub(crate) label_paragraph: Option<&'a BlockNode>,
    /// the block is a paragraph that the leaf's `or_none` accepts in place of its list or
    /// table
    pub(crate) none: bool,
}

impl LeafBinding<'_, '_> {
    /// The block the leaf reads, or `None` when there is none.
    pub(crate) fn block(&self) -> Option<&BlockNode> {
        self.inline_answer.as_ref().or(self.section_block)
    }
}

/// The leaves of a section's content, each with the block it reads.
pub(crate) struct SectionLeaves<'a, 'c> {
    /// each leaf, in declared order
    pub(crate) leaves: Vec<LeafBinding<'a, 'c>>,
    /// by index into the section's blocks: whether a leaf reads the block or it is a leaf's
    /// label paragraph
    read: Vec<bool>,
}

/// Bind each leaf of `content` to the block it reads in `node`, as the TS `bindLeaves`
/// does. With no content there are no leaves and no block is read.
///
/// A leaf with a label finds the section's first paragraph that starts with the label
/// ([`label_rest`]). When the paragraph goes on after the label's `:` and the leaf takes a
/// paragraph there (a paragraph leaf, or a list or table leaf whose `or_none` accepts the
/// rest), the leaf reads the rest: a paragraph of its own at the label paragraph's position
/// and range. Otherwise it reads the next block of a leaf kind after the label paragraph.
/// The label paragraph of another leaf in `content` ends that search with no block, so a
/// part left empty does not read the next part's label. Any other leaf reads
/// [`SectionNode::block_index_for`]`(key)`.
pub(crate) fn bind_leaves<'a, 'c>(
    node: &'a SectionNode,
    content: Option<&'c SectionContent>,
) -> SectionLeaves<'a, 'c> {
    let entries = content.map(content_leaves).unwrap_or_default();
    let label_keys: Vec<Option<String>> = entries
        .iter()
        .map(|(_, leaf)| leaf.label.as_deref().map(|l| select_key(l, ':')))
        .collect();
    let mut read = vec![false; node.blocks.len()];
    let leaves = entries
        .iter()
        .enumerate()
        .map(|(i, &(key, leaf))| {
            let (block_idx, label_idx, inline_answer) = match &label_keys[i] {
                None => (node.block_index_for(key), None, None),
                Some(label_key) => {
                    let other_keys: Vec<&str> = label_keys
                        .iter()
                        .enumerate()
                        .filter(|&(j, _)| j != i)
                        .filter_map(|(_, k)| k.as_deref())
                        .collect();
                    labelled_block(node, leaf, label_key, &other_keys)
                }
            };
            for idx in block_idx.into_iter().chain(label_idx) {
                read[idx] = true;
            }
            let section_block = block_idx.map(|i| &node.blocks[i]);
            let none = inline_answer
                .as_ref()
                .or(section_block)
                .is_some_and(|b| reads_as_none(b, leaf));
            LeafBinding {
                key,
                leaf,
                section_block,
                inline_answer,
                label_paragraph: label_idx.map(|i| &node.blocks[i]),
                none,
            }
        })
        .collect();
    SectionLeaves { leaves, read }
}

/// For a leaf with a label, as [`bind_leaves`] says: the index of the section's block it
/// reads, the index of its label paragraph, and the answer on the label line it reads
/// instead. `label_key` is the leaf's label and `other_keys` the other leaves' labels, read
/// by [`select_key`].
fn labelled_block(
    node: &SectionNode,
    leaf: &LeafSpec,
    label_key: &str,
    other_keys: &[&str],
) -> (Option<usize>, Option<usize>, Option<BlockNode>) {
    let is_other_label = |b: &BlockNode| {
        matches!(b, BlockNode::Paragraph { text, .. }
            if other_keys.iter().any(|k| label_rest(text, k).is_some()))
    };
    for (i, b) in node.blocks.iter().enumerate() {
        let BlockNode::Paragraph {
            text, pos, range, ..
        } = b
        else {
            continue;
        };
        let Some(rest) = label_rest(text, label_key) else {
            continue;
        };
        if !rest.is_empty() {
            let answer = BlockNode::Paragraph {
                text: rest.to_string(),
                anchor: None,
                pos: *pos,
                range: range.clone(),
            };
            if leaf.kind == BlockKind::Paragraph || reads_as_none(&answer, leaf) {
                return (None, Some(i), Some(answer));
            }
        }
        let next = node.blocks[i + 1..]
            .iter()
            .take_while(|n| !is_other_label(n))
            .position(|n| n.leaf_kind().is_some())
            .map(|j| i + 1 + j);
        return (next, Some(i), None);
    }
    (None, None, None)
}

/// What follows a label in paragraph text. `key` is the label as [`select_key`] reads it
/// with `:`, and the text is read the same way. `Some("")` when the text is only the label
/// (`Sources read` or `Sources read:`), the rest after the label's `:`, trimmed, when the
/// text goes on (`Searches: None.` gives `None.`), and `None` when the text does not start
/// with the label. An empty key matches nothing.
pub(crate) fn label_rest<'t>(text: &'t str, key: &str) -> Option<&'t str> {
    if key.is_empty() {
        return None;
    }
    let start = crate::js::trim_start(text);
    let lower = start.to_lowercase();
    if !lower.starts_with(key) {
        return None;
    }
    if strip_suffix(&lower, ':') == key {
        return Some("");
    }
    // Only `:` lower-cases to `:`, so the colons of `start` and `lower` pair up in order.
    start
        .match_indices(':')
        .zip(lower.match_indices(':'))
        .find(|(_, (j, _))| strip_suffix(&lower[..*j], ':') == key)
        .map(|((i, _), _)| crate::js::trim(&start[i + 1..]))
}

/// Text as a label (`suffix` `:`) or an `or_none` word (`suffix` `.`) compares it: trimmed,
/// one trailing `suffix` removed, trimmed again, lower case. The TS `selectKey` reads text
/// the same way.
pub(crate) fn select_key(text: &str, suffix: char) -> String {
    strip_suffix(text, suffix).to_lowercase()
}

/// `text` trimmed, without one trailing `suffix`, and trimmed again.
fn strip_suffix(text: &str, suffix: char) -> &str {
    let trimmed = crate::js::trim(text);
    crate::js::trim(trimmed.strip_suffix(suffix).unwrap_or(trimmed))
}

/// The blocks of a section that none of `leaves` reads and that
/// [`counts_as_extra_block`] accepts, in document order.
pub(crate) fn extra_blocks<'a>(
    node: &'a SectionNode,
    leaves: &SectionLeaves<'_, '_>,
) -> impl Iterator<Item = &'a BlockNode> {
    node.blocks
        .iter()
        .zip(leaves.read.iter())
        .filter(|&(b, &read)| !read && counts_as_extra_block(b))
        .map(|(b, _)| b)
}

/// Whether a block that no leaf checks is reported under `extraBlocks: error`. Content a
/// reader sees counts. HTML (most often a comment), a thematic break and footnote definitions
/// do not: they are markup around the content, and footnotes gather in the document's last
/// section.
pub(crate) fn counts_as_extra_block(block: &BlockNode) -> bool {
    match block {
        BlockNode::Table { .. }
        | BlockNode::List { .. }
        | BlockNode::Code { .. }
        | BlockNode::Paragraph { .. }
        | BlockNode::Quote { .. } => true,
        BlockNode::Html { .. }
        | BlockNode::ThematicBreak { .. }
        | BlockNode::FootnoteDefinition { .. } => false,
    }
}

/// True when `block` is a paragraph that says there is nothing, and `leaf` is a list or
/// table leaf whose `or_none` accepts it: the paragraph's text, trimmed and without one
/// trailing `.`, equals one of the words read the same way, ignoring case. The comparison
/// is plain text, so the TS package decides the same.
fn reads_as_none(block: &BlockNode, leaf: &LeafSpec) -> bool {
    let BlockNode::Paragraph { text, .. } = block else {
        return false;
    };
    if !matches!(leaf.kind, BlockKind::List | BlockKind::Table) {
        return false;
    }
    let Some(words) = leaf.or_none.as_deref() else {
        return false;
    };
    let text = select_key(text, '.');
    words.iter().any(|w| select_key(w, '.') == text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{
        AnyOrderOpts, any_order, any_order_with, one_of, optional, section, section_with,
    };
    use crate::finding::SourcePos;
    use crate::parse::parse_document;

    fn node(name: &str) -> SectionNode {
        SectionNode::new(name, 2, SourcePos::line(1))
    }

    #[test]
    fn a_section_fills_the_first_slot_that_names_it_once_unless_repeatable() {
        let specs = vec![
            optional(section("A")),
            one_of(["B", "Bee"]),
            section_with(
                "C",
                SectionOpts {
                    repeatable: true,
                    ..Default::default()
                },
            ),
            section("A"),
        ];
        let slots = slots_of(&specs);
        assert_eq!(slots.len(), 4);
        assert!(slots[0].optional);
        let nodes: Vec<SectionNode> = ["A", "B", "Bee", "C", "C", "X", "A"]
            .into_iter()
            .map(node)
            .collect();
        let got: Vec<(Option<usize>, bool)> = bind_slots(&nodes, &slots)
            .iter()
            .map(|b| (b.slot_idx, b.fills))
            .collect();
        assert_eq!(
            got,
            vec![
                (Some(0), true),
                (Some(1), true),
                (Some(1), false), // a second spelling of a filled alias set
                (Some(2), true),
                (Some(2), true), // a repeatable slot takes every occurrence
                (None, false),
                (Some(0), false), // the first slot that names it, already filled
            ]
        );
    }

    #[test]
    fn each_any_order_member_is_a_slot_at_the_group_index() {
        let specs = vec![
            section("A"),
            any_order_with(
                vec![section("W1"), optional(section("W2"))],
                AnyOrderOpts {
                    description: Some("group".into()),
                },
            ),
            optional(any_order(vec![section("V")])),
        ];
        let got: Vec<(usize, &str, bool, bool, Option<&str>)> = slots_of(&specs)
            .iter()
            .map(|s| {
                (
                    s.spec_idx,
                    s.names[0].as_str(),
                    s.optional,
                    s.grouped,
                    s.group_description,
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                (0, "A", false, false, None),
                (1, "W1", false, true, Some("group")),
                (1, "W2", true, true, Some("group")),
                (2, "V", true, true, None), // optional() around the group
            ]
        );
    }

    #[test]
    fn select_key_trims_drops_one_suffix_and_lower_cases() {
        assert_eq!(select_key("  Sources READ :  ", ':'), "sources read");
        assert_eq!(select_key("None .", '.'), "none");
        assert_eq!(select_key("N/A..", '.'), "n/a.");
        assert_eq!(select_key(" : ", ':'), "");
    }

    #[test]
    fn label_rest_matches_the_label_with_or_without_its_colon_in_any_case() {
        fn rest<'t>(text: &'t str, label: &str) -> Option<&'t str> {
            label_rest(text, &select_key(label, ':'))
        }
        for text in ["Sources read:", "Sources read", "  sources READ :  "] {
            assert_eq!(rest(text, "Sources read"), Some(""), "{text}");
        }
        assert_eq!(rest("Sources read:", "Sources read:"), Some(""));
        assert_eq!(
            rest(
                "Searches that returned nothing: None.",
                "Searches that returned nothing"
            ),
            Some("None.")
        );
        assert_eq!(rest("Note: see: below", "Note: see"), Some("below"));
        assert_eq!(rest("Note: see: below", "Note"), Some("see: below"));
        assert_eq!(rest("  NOTE : below", "note"), Some("below"));
        assert_eq!(rest("Sources read more:", "Sources read"), None);
        assert_eq!(rest("Sources", "Sources read"), None);
        assert_eq!(rest("Sources read - a", "Sources read"), None);
        assert_eq!(rest("", ":"), None);
        assert_eq!(rest(": x", ""), None);
    }

    #[test]
    fn a_labelled_leaf_reads_the_block_after_its_label_paragraph() {
        let tree = parse_document(
            "## S\n\nIntro.\n\nSources read:\n\n<!-- c -->\n\n- a\n\nSearches: None.\n\nLast:\n",
        );
        let node = &tree.root.sections[0];
        let list = |label: &str| LeafSpec::list().labelled(label);
        let single = |leaf: LeafSpec| SectionContent::Single(leaf);

        let content = SectionContent::Anchored(vec![("sources".into(), list("Sources read"))]);
        let bound = bind_leaves(node, Some(&content));
        let sources = &bound.leaves[0];
        assert_eq!(sources.key, Some("sources"));
        assert_eq!(sources.block().map(BlockNode::kind_name), Some("list"));
        assert_eq!(sources.label_paragraph.map(|b| b.pos().line), Some(5));

        // An answer on the label line is a paragraph of its own at the label's line, when
        // the leaf takes it.
        let content = single(list("searches").or_none(["None"]));
        let bound = bind_leaves(node, Some(&content));
        let Some(BlockNode::Paragraph { text, pos, .. }) = bound.leaves[0].block() else {
            panic!("expected a paragraph")
        };
        assert_eq!((text.as_str(), pos.line), ("None.", 11));
        assert!(bound.leaves[0].none);
        assert!(
            !node
                .blocks
                .iter()
                .any(|b| std::ptr::eq(b, bound.leaves[0].block().unwrap()))
        );

        // No label paragraph, or nothing after it, is no block.
        let content = single(list("Missing"));
        let bound = bind_leaves(node, Some(&content));
        assert!(bound.leaves[0].block().is_none() && bound.leaves[0].label_paragraph.is_none());
        let content = single(LeafSpec::code().labelled("Last"));
        let bound = bind_leaves(node, Some(&content));
        assert!(bound.leaves[0].block().is_none());
        assert_eq!(
            bound.leaves[0].label_paragraph.map(|b| b.pos().line),
            Some(13)
        );

        // A leaf without a label reads `block_index_for`, and no content reads nothing.
        let content = single(LeafSpec::list());
        let bound = bind_leaves(node, Some(&content));
        assert!(std::ptr::eq(
            bound.leaves[0].block().unwrap(),
            &node.blocks[node.block_index_for(None).unwrap()]
        ));
        let lines = |leaves: &SectionLeaves<'_, '_>| -> Vec<u32> {
            extra_blocks(node, leaves).map(|b| b.pos().line).collect()
        };
        assert_eq!(lines(&bind_leaves(node, None)), vec![3, 5, 9, 11, 13]);

        // extra_blocks leaves out the label paragraphs and the blocks they select.
        let content = SectionContent::Anchored(vec![
            ("sources".into(), list("Sources read")),
            ("searches".into(), list("Searches").or_none(["None"])),
        ]);
        assert_eq!(lines(&bind_leaves(node, Some(&content))), vec![3, 13]);
    }

    #[test]
    fn an_answer_the_leaf_does_not_take_falls_through_to_the_next_block() {
        let tree = parse_document("## S\n\nSources read: listed below.\n\n- a\n");
        let node = &tree.root.sections[0];
        let content =
            SectionContent::Single(LeafSpec::list().labelled("Sources read").or_none(["None"]));
        let bound = bind_leaves(node, Some(&content));
        assert_eq!(
            bound.leaves[0].block().map(BlockNode::kind_name),
            Some("list")
        );
        assert!(!bound.leaves[0].none);
        let content = SectionContent::Single(LeafSpec::max_words(3.0).labelled("Sources read"));
        let bound = bind_leaves(node, Some(&content));
        assert!(matches!(
            bound.leaves[0].block(),
            Some(BlockNode::Paragraph { text, .. }) if text == "listed below."
        ));
    }

    #[test]
    fn another_leafs_label_paragraph_ends_the_search() {
        let tree = parse_document("## S\n\nSummary:\n\nSources read:\n\n- a\n");
        let node = &tree.root.sections[0];
        let content = SectionContent::Anchored(vec![
            (
                "summary".into(),
                LeafSpec::max_words(5.0).labelled("Summary"),
            ),
            ("sources".into(), LeafSpec::list().labelled("Sources read")),
        ]);
        let bound = bind_leaves(node, Some(&content));
        assert!(bound.leaves[0].block().is_none());
        assert_eq!(
            bound.leaves[0].label_paragraph.map(|b| b.pos().line),
            Some(3)
        );
        assert_eq!(
            bound.leaves[1].block().map(BlockNode::kind_name),
            Some("list")
        );
        assert_eq!(extra_blocks(node, &bound).count(), 0);
    }
}
