//! The structure plane — the tree-grammar matcher, ported finding-for-
//! finding from the TS `structure.ts`.
//!
//! [`match_structure`] walks the projection's section tree against a level's ordered
//! `Spec[]`, recursing through `children`, and emits the `structure/*` findings:
//!
//! - section presence       — `structure/section-missing`
//! - ordering               — `structure/section-order` (order × gap)
//! - undeclared sections    — `structure/section-unknown` (under `allowUnknown: false`)
//! - gap windows            — `structure/gap-count`
//! - duplicates / aliases   — `structure/duplicate-section`
//! - camelCase collisions   — `structure/key-collision`
//! - repeatable bounds      — `structure/repeat-count`
//! - the block kind-gate    — `structure/block-missing`, `structure/block-kind`
//! - blocks no leaf reads   — `structure/extra-block` (under `extraBlocks: error`)
//! - anchors                — `structure/anchor-missing`
//! - node-local rules       — [`Rule`](crate::contract::Rule) carriers run here
//!
//! Kind and presence are structure; data shape is content. This plane reads
//! `LeafSpec::kind` only — the data checks are the content plane's ([`crate::content`]).

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::camel::to_camel_key;
use crate::contract::{ExtraBlocks, GapSpec, Order, SectionOpts, SectionSeq, Spec};
use crate::finding::Finding;
use crate::registry::{Ctx, FindingSpec};
use crate::slots::{
    LeafBinding, Slot, SlotBinding, bind_leaves, bind_slots, extra_blocks, slot_for, slots_of,
};
use crate::tree::{BlockKind, SectionNode};

// ── Spec inspection helpers ──────────────────────────────────────────────────────────

/// Whether `name` matches a declared REPEATABLE slot — its peers are admitted, not errors.
fn is_repeatable_name(slots: &[Slot<'_>], name: &str) -> bool {
    slots.iter().any(|s| s.repeatable && s.admits(name))
}

// ── The per-level match ──────────────────────────────────────────────────────────────

/// A doc section paired with the declared slot it matches (or `None` when unknown), from
/// the shared resolver ([`crate::slots`]).
type Assigned<'a> = SlotBinding<'a>;

/// Duplicate-heading and camelCase key-collision detection at one level. A
/// heading matching a declared REPEATABLE slot is exempt from both.
fn check_duplicate_headings(
    nodes: &[SectionNode],
    slots: &[Slot<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let mut seen_name: HashSet<&str> = HashSet::new();
    let mut seen_key: HashMap<String, &str> = HashMap::new(); // camelKey → first heading
    for node in nodes {
        if seen_name.contains(node.name.as_str()) {
            if !is_repeatable_name(slots, &node.name) {
                out.push(
                    ctx.finding(
                        FindingSpec::new(
                            "structure/duplicate-section",
                            format!(
                                "duplicate section ‘{}’; a heading must not repeat at one level",
                                node.name
                            ),
                        )
                        .pos(node.pos)
                        .section(&node.name)
                        .hint_opt(level_hint),
                    ),
                );
            }
            continue; // a duplicate cannot also collide a new key
        }
        seen_name.insert(&node.name);
        let key = to_camel_key(&node.name);
        if key.is_empty() {
            continue;
        }
        match seen_key.get(&key) {
            None => {
                seen_key.insert(key, &node.name);
            }
            Some(&first) if first != node.name && !is_repeatable_name(slots, &node.name) => {
                out.push(ctx.finding(
                    FindingSpec::new(
                        "structure/key-collision",
                        format!(
                            "‘{}’ and ‘{}’ collapse to the same key ‘{}’; headings must yield distinct keys at one level",
                            node.name, first, key
                        ),
                    )
                    .pos(node.pos)
                    .section(&node.name)
                    .hint_opt(level_hint),
                ));
            }
            Some(_) => {}
        }
    }
}

/// Repeatable-slot occurrence bounds (min / max) → `structure/repeat-count`. `max` bites
/// at the first surplus occurrence; `min` bites only once the slot is present (count 0
/// for a required slot is `structure/section-missing`, its absence — not its count).
fn check_repeat_bounds(
    nodes: &[SectionNode],
    slots: &[Slot<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    for slot in slots {
        if !slot.repeatable || (slot.min.is_none() && slot.max.is_none()) {
            continue;
        }
        let matches: Vec<&SectionNode> = nodes.iter().filter(|n| slot.admits(&n.name)).collect();
        let count = matches.len();
        if let Some(max) = slot.max
            && count > max
        {
            let mut spec = FindingSpec::new(
                "structure/repeat-count",
                format!(
                    "repeatable section ‘{}’ occurs {count} times; expected at most {max}",
                    slot.label()
                ),
            )
            .hint_opt(slot.hint(level_hint));
            if let Some(offender) = matches.get(max) {
                spec = spec.pos(offender.pos).section(&offender.name); // the first occurrence past the bound
            }
            out.push(ctx.finding(spec));
            continue;
        }
        if let Some(min) = slot.min
            && count > 0
            && count < min
        {
            let mut spec = FindingSpec::new(
                "structure/repeat-count",
                format!(
                    "repeatable section ‘{}’ occurs {count} times; expected at least {min}",
                    slot.label()
                ),
            )
            .hint_opt(slot.hint(level_hint));
            if let Some(first) = matches.first() {
                spec = spec.pos(first.pos).section(&first.name);
            }
            out.push(ctx.finding(spec));
        }
    }
}

/// Match one level: `nodes` (the sibling sections at this depth) against the level's
/// grammar. Emits findings, then recurses into declared sections' `children`.
/// `inherited` is the nearest enclosing `description`: the enclosing section's
/// effective hint, `None` at the body root.
fn match_level(
    nodes: &[SectionNode],
    seq: &SectionSeq,
    inherited: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let slots = slots_of(&seq.specs);
    let level_hint = seq.description.as_deref().or(inherited);

    check_duplicate_headings(nodes, &slots, level_hint, ctx, out);

    // Assign each section to the first declared slot that names it.
    let assigned: Vec<Assigned<'_>> = bind_slots(nodes, &slots);

    check_alias_ambiguity(&assigned, &slots, level_hint, ctx, out);
    check_missing_slots(&assigned, &slots, level_hint, ctx, out);
    check_repeat_bounds(nodes, &slots, level_hint, ctx, out);
    check_order_and_unknowns(seq, nodes, &slots, &assigned, level_hint, ctx, out);
    run_present_slot_checks(&assigned, &slots, level_hint, ctx, out);
}

/// oneOf / alias ambiguity: a second distinct spelling filling an already-filled
/// multi-name slot → `structure/duplicate-section`.
fn check_alias_ambiguity(
    assigned: &[Assigned<'_>],
    slots: &[Slot<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let mut slot_bound_by: HashMap<usize, &str> = HashMap::new(); // slotIdx → first heading
    for a in assigned {
        let Some(slot_idx) = a.slot_idx else { continue };
        let slot = &slots[slot_idx];
        if slot.repeatable || slot.names.len() <= 1 {
            continue; // single-spelling slots are handled by duplicate-section above
        }
        match slot_bound_by.get(&slot_idx) {
            None => {
                slot_bound_by.insert(slot_idx, &a.node.name);
            }
            Some(&bound) if bound != a.node.name => {
                out.push(ctx.finding(
                    FindingSpec::new(
                        "structure/duplicate-section",
                        format!(
                            "‘{}’ is a second spelling of an alias set already filled by ‘{bound}’; supply exactly one",
                            a.node.name
                        ),
                    )
                    .pos(a.node.pos)
                    .section(&a.node.name)
                    .hint_opt(level_hint),
                ));
            }
            Some(_) => {}
        }
    }
}

/// Required (non-optional) declared slots that no doc section filled →
/// `structure/section-missing`. A missing section has no line of its own, so the finding
/// has no `pos`. Its `section` is the slot's first declared name.
fn check_missing_slots(
    assigned: &[Assigned<'_>],
    slots: &[Slot<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let filled: HashSet<usize> = assigned.iter().filter_map(|a| a.slot_idx).collect();
    for (slot_idx, slot) in slots.iter().enumerate() {
        if slot.optional || filled.contains(&slot_idx) {
            continue;
        }
        let mut spec = FindingSpec::new(
            "structure/section-missing",
            format!("required section ‘{}’ is missing", slot.label()),
        )
        .hint_opt(slot.hint(level_hint));
        if let Some(first) = slot.names.first() {
            spec = spec.section(first);
        }
        out.push(ctx.finding(spec));
    }
}

/// Ordering + unknown-admission (see the TS `checkOrderAndUnknowns` for the matrix).
fn check_order_and_unknowns(
    seq: &SectionSeq,
    nodes: &[SectionNode],
    slots: &[Slot<'_>],
    assigned: &[Assigned<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let order = seq.opts.order;
    let allow_unknown = seq.opts.allow_unknown;

    match order {
        Order::RecognizedRelative => {
            check_recognized_relative(assigned, slots, level_hint, ctx, out)
        }
        Order::Strict => check_strict(
            nodes,
            &seq.specs,
            slots,
            allow_unknown,
            level_hint,
            ctx,
            out,
        ),
        Order::None => {}
    }

    if order == Order::Strict || allow_unknown {
        return;
    }

    // Unknowns are only legal at a gap; with no gap declared, each unknown is out of place.
    let has_gap = seq
        .specs
        .iter()
        .any(|s| matches!(s.unwrap_optional().0, Spec::Gap(_)));
    if !has_gap {
        emit_stray_unknowns(assigned, level_hint, ctx, out);
    } else {
        // A gap exists but the level is unordered — count all unknowns against the gap.
        check_unordered_gap(assigned, &seq.specs, level_hint, ctx, out);
    }
}

/// One `structure/section-unknown` per unknown section on a gap-less, unknown-forbidding level.
fn emit_stray_unknowns(
    assigned: &[Assigned<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    for a in assigned {
        if a.slot_idx.is_none() {
            out.push(ctx.finding(
                FindingSpec::new(
                    "structure/section-unknown",
                    format!(
                        "unexpected unknown section ‘{}’; unknown sections are not permitted here",
                        a.node.name
                    ),
                )
                .pos(a.node.pos)
                .section(&a.node.name)
                .hint_opt(level_hint),
            ));
        }
    }
}

/// The kind-gate, anchors, and node-local rules for each declared, present slot.
fn run_present_slot_checks(
    assigned: &[Assigned<'_>],
    slots: &[Slot<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    for a in assigned {
        let Some(slot_idx) = a.slot_idx else { continue };
        let slot = &slots[slot_idx];
        if let Some(opts) = slot.opts {
            run_section_checks(a.node, opts, slot.hint(level_hint), ctx, out);
        }
    }
}

/// recognized-relative: recognized sections must keep declared relative order; unknowns
/// interleave freely. A section whose spec index is *less* than the largest index
/// already seen is the out-of-place one. The members of an `anyOrder` group share one
/// spec index, so they may come in any order among themselves.
fn check_recognized_relative(
    assigned: &[Assigned<'_>],
    slots: &[Slot<'_>],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let mut max_spec: Option<usize> = None;
    for a in assigned {
        let Some(slot_idx) = a.slot_idx else { continue };
        let spec_idx = slots[slot_idx].spec_idx;
        if max_spec.is_some_and(|m| spec_idx < m) {
            out.push(ctx.finding(
                FindingSpec::new(
                    "structure/section-order",
                    format!(
                        "‘{}’ appears after a later-declared section; recognized sections must keep declared order",
                        a.node.name
                    ),
                )
                .pos(a.node.pos)
                .section(&a.node.name)
                .hint_opt(level_hint),
            ));
        } else {
            max_spec = Some(spec_idx);
        }
    }
}

/// The index of the first slot whose spec index is ≥ `from` and that names `name`.
fn matches_slot_from(slots: &[Slot<'_>], name: &str, from: usize) -> Option<usize> {
    slots
        .iter()
        .position(|s| s.spec_idx >= from && s.admits(name))
}

/// True when the slot stays on the cursor after it takes a section: it is repeatable, or
/// a group member.
fn stays_current(slot: &Slot<'_>) -> bool {
    slot.repeatable || slot.grouped
}

/// True when the walk may pass `slot` without a section for it: the slot is optional, or it
/// is a repeatable slot or a group member whose position already has a section. A
/// repeatable slot's bounds are checked separately (repeat-count), and a missing member is
/// `structure/section-missing`.
fn is_skippable(slot: &Slot<'_>, slots: &[Slot<'_>], fills: &[usize]) -> bool {
    slot.optional || (stays_current(slot) && position_filled(slots, fills, slot.spec_idx))
}

/// True when an unknown section may pass `slot`: the slot is optional, or it is a repeatable
/// slot or a group member that has a section of its own. A group with a required member
/// still unfilled holds an unknown section, as adjacent required slots would.
fn unknown_may_pass(slot: &Slot<'_>, fills: usize) -> bool {
    slot.optional || (stays_current(slot) && fills > 0)
}

/// True when the slot at spec index `at`, or any member of the `anyOrder` group there, has a
/// section. A filled position acts like an optional slot when a section for a later slot
/// arrives.
fn position_filled(slots: &[Slot<'_>], fills: &[usize], at: usize) -> bool {
    slots
        .iter()
        .zip(fills)
        .any(|(s, &n)| s.spec_idx == at && n > 0)
}

/// Set while unknown sections have moved the strict walk past declared slots.
struct Detour {
    /// The spec index the unknown sections started from.
    from: usize,
    /// The gap that took them, if any.
    gap: Option<usize>,
    /// How many of them that gap took.
    taken: usize,
}

/// strict: declared sections in declared order; unknown sections go to a `gap()` when one
/// is reachable, and are otherwise reported unless `allow_unknown`. A two-cursor walk over
/// (declared specs × doc sections), ported line-for-line from the TS `checkStrict`:
///   - A section that matches a later slot fills that slot. Each required slot it passes on
///     the way is recorded against it. When a section for one of those slots arrives later,
///     the early section is out of order and gets `structure/section-order`. A passed slot
///     that never arrives is only `structure/section-missing`.
///   - An unknown section skips optional and filled repeatable slots, and a group once each
///     required member has a section, and is counted toward a gap it reaches. Where a required slot or the end stops it, it gets
///     `structure/section-unknown` under `allow_unknown: false`.
///   - A declared section for a slot that unknown sections skipped, before any declared
///     section fills a slot, sends the walk back to where they started. Under
///     `allow_unknown: true` the gap count they added is taken back. Under
///     `allow_unknown: false` the walk goes back only when no gap took them, since there
///     they had to be in the gap.
///   - The members of an `anyOrder` group are slots at one spec index. The group stays on
///     the cursor, as a repeatable slot does, while sections for its members follow, in
///     any order. So an unknown section between two members is handled as one between two
///     adjacent slots, and a member after a section for a later slot is out of order.
fn check_strict(
    nodes: &[SectionNode],
    specs: &[Spec],
    slots: &[Slot<'_>],
    allow_unknown: bool,
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    // Per-spec gap windows: specIdx → admitted count (BTreeMap iterates in spec order,
    // matching the TS Map's insertion order).
    let mut gap_count: BTreeMap<usize, usize> = specs
        .iter()
        .enumerate()
        .filter(|(_, s)| matches!(s.unwrap_optional().0, Spec::Gap(_)))
        .map(|(i, _)| (i, 0))
        .collect();

    // How many sections each slot (by index in `slots`) has taken so far. A repeatable slot
    // stays on the cursor while matching sections follow, so its count can exceed one.
    let mut fills = vec![0usize; slots.len()];

    // The next declared section that fills a slot clears it.
    let mut detour: Option<Detour> = None;

    // Required slots that a section for a later slot jumped over: slot index → that early
    // section's index in `nodes`. A section that then arrives for one of these slots shows
    // the early one was out of order.
    let mut jumped_by: BTreeMap<usize, usize> = BTreeMap::new();

    let mut spec_idx = 0usize;
    let mut doc_idx = 0usize;
    while doc_idx < nodes.len() {
        let node = &nodes[doc_idx];

        // A declared section whose slot is already behind the walk. It is out of order
        // when its slot was an optional one skipped for a later section, or a filled
        // repeatable slot or group that a later section closed. When its slot is a required
        // one that a later section jumped over, the early section is the one out of order,
        // and it is reported here, once. A second section for a filled non-repeatable slot
        // or group member is `structure/duplicate-section`. Either way it neither moves the
        // walk nor counts toward a gap.
        let passed_idx = slots
            .iter()
            .position(|s| s.spec_idx < spec_idx && s.admits(&node.name));
        let passed = passed_idx.map(|i| &slots[i]);
        if let (Some(p), Some(d)) = (passed, &detour)
            && p.spec_idx >= d.from
            && (allow_unknown || d.gap.is_none())
        {
            // Unknown sections skipped this slot. They came before it, so go back to where
            // they started and check the section again.
            if let Some(g) = d.gap {
                *gap_count.entry(g).or_insert(0) -= d.taken;
            }
            spec_idx = d.from;
            detour = None;
            continue;
        }
        if let (Some(passed), Some(passed_idx)) = (passed, passed_idx) {
            let filled = position_filled(slots, &fills, passed.spec_idx);
            if let Some(early_idx) = jumped_by.get(&passed_idx).copied() {
                let early = &nodes[early_idx];
                out.push(ctx.finding(
                    FindingSpec::new(
                        "structure/section-order",
                        format!(
                            "‘{}’ appears before required section ‘{}’; strict order is violated",
                            early.name,
                            passed.label()
                        ),
                    )
                    .pos(early.pos)
                    .section(&early.name)
                    .hint_opt(level_hint),
                ));
                // One finding per early section, however many of the slots it passed arrive.
                jumped_by.retain(|_, n| *n != early_idx);
            } else if (passed.optional && !filled)
                || (stays_current(passed) && filled && !(passed.grouped && fills[passed_idx] > 0))
            {
                out.push(ctx.finding(
                    FindingSpec::new(
                        "structure/section-order",
                        format!(
                            "‘{}’ appears after a later declared section; strict order is violated",
                            node.name
                        ),
                    )
                    .pos(node.pos)
                    .section(&node.name)
                    .hint_opt(level_hint),
                ));
            }
            doc_idx += 1;
            continue;
        }

        if spec_idx >= specs.len() {
            // Past the declared sequence — a trailing gap absorbs extras, else an unknown
            // is out of place.
            admit_past_sequence(
                node,
                specs,
                slots,
                allow_unknown,
                level_hint,
                &mut gap_count,
                ctx,
                out,
            );
            doc_idx += 1;
            continue;
        }

        let (inner, _) = specs[spec_idx].unwrap_optional();
        if matches!(inner, Spec::Gap(_)) {
            // Does this section anchor a later slot? Then close the gap and re-evaluate.
            if matches_slot_from(slots, &node.name, spec_idx + 1).is_some() {
                spec_idx += 1;
                continue;
            }
            *gap_count.entry(spec_idx).or_insert(0) += 1;
            if let Some(d) = &mut detour {
                d.gap = Some(spec_idx);
                d.taken += 1;
            }
            doc_idx += 1;
            continue;
        }

        // A section/oneOf slot, or an `anyOrder` group of member slots, at the cursor.
        let matched = slots
            .iter()
            .position(|s| s.spec_idx == spec_idx && s.admits(&node.name));
        if let Some(matched) = matched {
            fills[matched] += 1;
            detour = None;
            // A repeatable slot or a group stays on the cursor to consume consecutive
            // matching peers.
            if !stays_current(&slots[matched]) {
                spec_idx += 1;
            }
            doc_idx += 1;
            continue;
        }

        // Doesn't match the cursor slot. If it matches a later slot, it jumps there, and
        // each required slot it passes is recorded, so a section for it that comes later
        // shows this one was early.
        if let Some(later_idx) = matches_slot_from(slots, &node.name, spec_idx + 1) {
            let later = &slots[later_idx];
            for (i, s) in slots.iter().enumerate() {
                if s.spec_idx >= spec_idx
                    && s.spec_idx < later.spec_idx
                    && !is_skippable(s, slots, &fills)
                {
                    jumped_by.entry(i).or_insert(doc_idx);
                }
            }
            // This section fills the later slot. As for the cursor slot, a repeatable one or
            // a group stays on the cursor for the next matching section, and any other is
            // done.
            fills[later_idx] += 1;
            detour = None;
            spec_idx = if stays_current(later) {
                later.spec_idx
            } else {
                later.spec_idx + 1
            };
            doc_idx += 1;
            continue;
        }

        // The cursor slot, or every member of the cursor group, is optional or already
        // filled → skip it. Only an unknown section gets here, so record where its detour
        // started.
        if slots
            .iter()
            .zip(&fills)
            .filter(|(s, _)| s.spec_idx == spec_idx)
            .all(|(s, &n)| unknown_may_pass(s, n))
        {
            detour.get_or_insert(Detour {
                from: spec_idx,
                gap: None,
                taken: 0,
            });
            spec_idx += 1;
            continue;
        }

        // An unknown section sitting on a required slot with no gap here.
        if slot_for(slots, &node.name).is_none() {
            if !allow_unknown {
                out.push(ctx.finding(
                    FindingSpec::new(
                        "structure/section-unknown",
                        format!(
                            "unexpected section ‘{}’ in the strict prefix; extras are only permitted after a gap",
                            node.name
                        ),
                    )
                    .pos(node.pos)
                    .section(&node.name)
                    .hint_opt(level_hint),
                ));
            }
            doc_idx += 1;
            continue;
        }

        // Not reached: a declared section matches the cursor slot, a later one, or
        // (handled at the top of the loop) an earlier one. Move on so the walk ends.
        spec_idx += 1;
    }

    emit_gap_counts(&gap_count, specs, slots, nodes, level_hint, ctx, out);
}

/// A doc section encountered past the declared spec sequence: a trailing gap absorbs it;
/// otherwise an unknown is out of place under `allowUnknown: false`.
#[allow(clippy::too_many_arguments)]
fn admit_past_sequence(
    node: &SectionNode,
    specs: &[Spec],
    slots: &[Slot<'_>],
    allow_unknown: bool,
    level_hint: Option<&str>,
    gap_count: &mut BTreeMap<usize, usize>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let last_was_gap = specs
        .last()
        .is_some_and(|s| matches!(s.unwrap_optional().0, Spec::Gap(_)));
    let known = slot_for(slots, &node.name).is_some();
    if !known && !last_was_gap && !allow_unknown {
        out.push(
            ctx.finding(
                FindingSpec::new(
                    "structure/section-unknown",
                    format!(
                        "unexpected section ‘{}’ after the declared sequence",
                        node.name
                    ),
                )
                .pos(node.pos)
                .section(&node.name)
                .hint_opt(level_hint),
            ),
        );
    } else if !known && last_was_gap {
        *gap_count.entry(specs.len() - 1).or_insert(0) += 1;
    }
}

/// Check each gap window's admitted count against its bounds → `structure/gap-count`.
fn emit_gap_counts(
    gap_count: &BTreeMap<usize, usize>,
    specs: &[Spec],
    slots: &[Slot<'_>],
    nodes: &[SectionNode],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    for (&gap_spec_idx, &count) in gap_count {
        let Spec::Gap(gap) = specs[gap_spec_idx].unwrap_optional().0 else {
            continue;
        };
        if let Some(message) = gap_bound_message(gap, count) {
            let mut spec = FindingSpec::new("structure/gap-count", message).hint_opt(level_hint);
            if let Some(pos) = gap_anchor_pos(slots, nodes, gap_spec_idx) {
                spec = spec.pos(pos);
            }
            out.push(ctx.finding(spec));
        }
    }
}

/// The violation message for a gap window's admitted `count`, or `None` when in bounds.
fn gap_bound_message(gap: &GapSpec, count: usize) -> Option<String> {
    if let Some(min) = gap.min
        && count < min
    {
        return Some(format!(
            "gap admitted {count} unknown sections; expected at least {min}"
        ));
    }
    if let Some(max) = gap.max
        && count > max
    {
        return Some(format!(
            "gap admitted {count} unknown sections; expected at most {max}"
        ));
    }
    None
}

/// Count unknowns against a single gap on an *unordered* level with `allowUnknown: false`.
fn check_unordered_gap(
    assigned: &[Assigned<'_>],
    specs: &[Spec],
    level_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let Some(gap) = specs.iter().find_map(|s| match s.unwrap_optional().0 {
        Spec::Gap(g) => Some(g),
        _ => None,
    }) else {
        return;
    };
    let count = assigned.iter().filter(|a| a.slot_idx.is_none()).count();
    if let Some(message) = gap_bound_message(gap, count) {
        out.push(
            ctx.finding(FindingSpec::new("structure/gap-count", message).hint_opt(level_hint)),
        );
    }
}

/// The pos a gap-count finding carries: the first present heading of the slot immediately
/// following the gap, else omitted.
fn gap_anchor_pos(
    slots: &[Slot<'_>],
    nodes: &[SectionNode],
    gap_spec_idx: usize,
) -> Option<crate::finding::SourcePos> {
    let after = slots.iter().find(|s| s.spec_idx > gap_spec_idx)?.spec_idx;
    nodes
        .iter()
        .find(|n| {
            slots
                .iter()
                .any(|s| s.spec_idx == after && s.admits(&n.name))
        })
        .map(|n| n.pos)
}

// ── Per-section checks: kind-gate, anchors, node-local rules, recursion ──────────────

fn run_section_checks(
    node: &SectionNode,
    opts: &SectionOpts,
    section_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    // Anchor presence — a declared `^anchor` must resolve to a block or section anchor.
    if let Some(anchor) = &opts.anchor
        && !anchor_resolves(node, anchor)
    {
        out.push(
            ctx.finding(
                FindingSpec::new(
                    "structure/anchor-missing",
                    format!(
                        "section ‘{}’ is missing required block-id ^{anchor}",
                        node.name
                    ),
                )
                .pos(node.pos)
                .section(&node.name)
                .hint_opt(section_hint),
            ),
        );
    }

    // The content kind-gate — a single leaf, or named leaves bound by `^anchor` or by label.
    let leaves = bind_leaves(node, opts.content.as_ref());
    for binding in &leaves.leaves {
        kind_gate(node, binding, section_hint, ctx, out);
    }

    if opts.extra_blocks == ExtraBlocks::Error {
        for block in extra_blocks(node, &leaves) {
            out.push(
                ctx.finding(
                    FindingSpec::new(
                        "structure/extra-block",
                        format!(
                            "{} in section ‘{}’ is not declared in its content",
                            block.kind_name(),
                            node.name
                        ),
                    )
                    .pos(block.pos())
                    .section(&node.name)
                    .hint_opt(section_hint),
                ),
            );
        }
    }

    // Node-local rules (including section-scoped text constraints) — findings that carry
    // no nearer hint inherit the bound section's effective hint.
    for r in &opts.rules {
        for mut finding in r.run(node, ctx) {
            if finding.hint.is_none() {
                finding.hint = section_hint.map(str::to_string);
            }
            out.push(finding);
        }
    }

    // Recurse into declared children.
    if let Some(children) = &opts.children {
        match_level(&node.sections, children, section_hint, ctx, out);
    }
}

/// Whether an anchor id resolves to a block-bound or section-level anchor in this section.
fn anchor_resolves(node: &SectionNode, id: &str) -> bool {
    node.anchors.iter().any(|a| a == id) || node.blocks.iter().any(|b| b.anchor() == Some(id))
}

/// The kind-gate: a declared content slot must be filled by a block of the expected kind
/// ([`bind_leaves`]), or by a paragraph that a list or table leaf's `or_none` accepts.
/// No block is `structure/block-missing`: no block of a leaf kind, no block with the record
/// key's anchor, no paragraph with the leaf's label, or no block of a leaf kind after that
/// paragraph and before another leaf's label paragraph. It is placed on the label paragraph
/// when there is one, else on the heading.
/// Data shape (columns / rows / items) is NOT checked here — that is the content plane.
fn kind_gate(
    node: &SectionNode,
    binding: &LeafBinding<'_, '_>,
    section_hint: Option<&str>,
    ctx: &Ctx,
    out: &mut Vec<Finding>,
) {
    let leaf = binding.leaf;
    let expected = leaf.kind;
    let leaf_hint = leaf.description.as_deref().or(section_hint);
    let Some(candidate) = binding.block() else {
        let message = block_missing_message(
            &node.name,
            expected,
            binding.key,
            leaf.label.as_deref(),
            binding.label_paragraph.is_some(),
        );
        let pos = binding.label_paragraph.map_or(node.pos, |p| p.pos());
        out.push(
            ctx.finding(
                FindingSpec::new("structure/block-missing", message)
                    .pos(pos)
                    .section(&node.name)
                    .hint_opt(leaf_hint),
            ),
        );
        return;
    };
    if candidate.leaf_kind() != Some(expected) && !binding.none {
        out.push(
            ctx.finding(
                FindingSpec::new(
                    "structure/block-kind",
                    format!(
                        "block in section ‘{}’ is a {}; expected a {expected}",
                        node.name,
                        candidate.kind_name()
                    ),
                )
                .pos(candidate.pos())
                .section(&node.name)
                .hint_opt(leaf_hint),
            ),
        );
    }
}

/// The message of a `structure/block-missing` finding, by how the leaf selects its block.
fn block_missing_message(
    section: &str,
    expected: BlockKind,
    key: Option<&str>,
    label: Option<&str>,
    label_found: bool,
) -> String {
    match (label, key) {
        (Some(label), _) if label_found => {
            format!("section ‘{section}’ has no {expected} block after the label ‘{label}’")
        }
        (Some(label), _) => {
            format!("section ‘{section}’ is missing the label ‘{label}’ for a {expected} block")
        }
        (None, Some(key)) => format!("section ‘{section}’ is missing a {expected} block at ^{key}"),
        (None, None) => format!("section ‘{section}’ is missing a {expected} block"),
    }
}

// ── Public entry ──────────────────────────────────────────────────────────────────────

/// Walk the projection's top-level sections against the body grammar, emitting every
/// `structure/*` finding in emission order; `validate` applies the deterministic sort.
pub fn match_structure(root: &SectionNode, body: &SectionSeq, ctx: &Ctx) -> Vec<Finding> {
    let mut out = Vec::new();
    match_level(&root.sections, body, None, ctx, &mut out);
    out
}

/// Emit `structure/heading-depth-jump` (warn) for a sub-heading nested more than one
/// level below its parent (H2 → H4). Contract-independent: it scans the projected tree,
/// not the grammar. The synthetic root's direct children are not checked (H1-title → H2
/// is the normal step).
pub fn scan_heading_depth_jumps(root: &SectionNode, ctx: &Ctx) -> Vec<Finding> {
    fn walk(parent: &SectionNode, is_root: bool, ctx: &Ctx, out: &mut Vec<Finding>) {
        for child in &parent.sections {
            if !is_root && child.depth > parent.depth + 1 {
                out.push(
                    ctx.finding(
                        FindingSpec::new(
                            "structure/heading-depth-jump",
                            format!(
                                "heading ‘{}’ (H{}) skips a level under ‘{}’ (H{})",
                                child.name, child.depth, parent.name, parent.depth
                            ),
                        )
                        .pos(child.pos)
                        .section(&child.name),
                    ),
                );
            }
            walk(child, false, ctx, out);
        }
    }
    let mut out = Vec::new();
    walk(root, true, ctx, &mut out);
    out
}

// ── Tests: hand-ported TS validation fixtures (structure cases) ──────────────────────
//
// Each test is one fixture from `packages/ts/markdown-contract/tests/fixtures/validation/`: the same
// contract (built programmatically), the same verbatim markdown, and the fixture's
// pinned `{id, level?, line?}` expectations. The conformance suite
// (`tests/conformance.rs`) pins the declarative path; these
// inline ports pin the programmatic builder path.

#[cfg(test)]
mod tests {
    use crate::contract::{
        AnyOrderOpts, Contract, ExtraBlocks, LeafSpec, LevelOpts, ListConfig, Order,
        SectionContent, SectionOpts, Spec, TableConfig, any_order, any_order_with, gap, gap_bounds,
        one_of, optional, rule, section, section_with, sections,
    };
    use crate::finding::{Finding, FindingLevel};
    use crate::registry::FindingSpec;
    use crate::validate::validate;

    /// The corpus golden shape: `(id, level, line)` per finding, in engine order.
    fn brief(findings: &[Finding]) -> Vec<(&str, FindingLevel, Option<u32>)> {
        findings
            .iter()
            .map(|f| (f.id.as_str(), f.level, f.pos.map(|p| p.line)))
            .collect()
    }

    fn body(opts: LevelOpts, specs: Vec<Spec>) -> Contract {
        Contract::new().body(sections(opts, specs))
    }

    const ORDERED_OPEN: LevelOpts = LevelOpts {
        order: Order::None,
        allow_unknown: true,
    };

    // v01 — single required section, exact heading text.
    #[test]
    fn v01_single_required_section() {
        let c = body(LevelOpts::default(), vec![section("Overview")]);
        let pass = "## Overview\n\nThis document records the rollout plan for the cache layer. It covers scope,\nsequencing, and the rollback path in plain prose.\n";
        assert_eq!(validate(pass, &c, "notes/rollout.md"), vec![]);
        let fail = "## Summary\n\nThis document records the rollout plan for the cache layer. It covers scope,\nsequencing, and the rollback path in plain prose.\n";
        assert_eq!(
            brief(&validate(fail, &c, "notes/rollout.md")),
            vec![("structure/section-missing", FindingLevel::Error, None)]
        );
    }

    // v01a — required section absent behind an H1 title; the finding has no pos.
    #[test]
    fn v01a_required_section_absent() {
        let c = body(ORDERED_OPEN, vec![section("Overview")]);
        let pass = "# Widget notes\n\n## Overview\n\nWidgets are small. This document collects loose notes about them.";
        assert_eq!(validate(pass, &c, "notes/widget.md"), vec![]);
        let fail = "# Widget notes\n\n## Background\n\nWidgets are small. This document collects loose notes about them.";
        assert_eq!(
            brief(&validate(fail, &c, "notes/widget.md")),
            vec![("structure/section-missing", FindingLevel::Error, None)]
        );
    }

    // v02 — several required sections; only the absent one is flagged.
    #[test]
    fn v02_multiple_required_sections() {
        let c = body(
            ORDERED_OPEN,
            vec![section("Title"), section("Overview"), section("Status")],
        );
        let pass = "## Title\n\nAdopt the markdown-contract engine.\n\n## Overview\n\nA generic combinator grammar over a positioned section tree.\n\n## Status\n\nProposed.";
        assert_eq!(validate(pass, &c, "note.md"), vec![]);
        let fail = "## Title\n\nAdopt the markdown-contract engine.\n\n## Status\n\nProposed.";
        assert_eq!(
            brief(&validate(fail, &c, "note.md")),
            vec![("structure/section-missing", FindingLevel::Error, None)]
        );
    }

    // v02a — one of several required missing → exactly one section-missing finding.
    #[test]
    fn v02a_one_of_several_missing() {
        let c = body(
            ORDERED_OPEN,
            vec![section("Title"), section("Overview"), section("Status")],
        );
        let fail = "## Title\n\nA short working title for the note.\n\n## Status\n\nopen/draft";
        let out = validate(fail, &c, "docs/note.md");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "structure/section-missing");
        assert!(out[0].message.contains("‘Overview’"));
    }

    // v03a — sibling heading repeated → structure/duplicate-section at the repeat.
    #[test]
    fn v03a_duplicate_section_heading() {
        let c = body(
            ORDERED_OPEN,
            vec![section("Title"), optional(section("Overview"))],
        );
        assert_eq!(validate("## Title\n## Overview", &c, "note.md"), vec![]);
        assert_eq!(
            brief(&validate(
                "## Title\n## Overview\n## Overview",
                &c,
                "note.md"
            )),
            vec![("structure/duplicate-section", FindingLevel::Error, Some(3))]
        );
    }

    // v04 — recognized-relative: unknowns interleave freely; a reversed recognized pair fails.
    #[test]
    fn v04_recognized_relative_order() {
        let c = body(
            LevelOpts {
                order: Order::RecognizedRelative,
                allow_unknown: true,
            },
            vec![section("Title"), section("Overview"), section("Status")],
        );
        let pass = "## Title\n\nA short heading section.\n\n## Extra\n\nAn author-added aside the contract never names.\n\n## Overview\n\nWhat this document covers.\n\n## Status\n\nopen";
        assert_eq!(validate(pass, &c, "docs/note.md"), vec![]);
        let fail = "## Overview\n\nWhat this document covers.\n\n## Extra\n\nAn author-added aside the contract never names.\n\n## Title\n\nA short heading section.\n\n## Status\n\nopen";
        assert_eq!(
            brief(&validate(fail, &c, "docs/note.md")),
            vec![("structure/section-order", FindingLevel::Error, Some(9))]
        );
    }

    // v04a — recognized pair reversed; the finding localizes to the Title heading, line 5.
    #[test]
    fn v04a_recognized_relative_out_of_order() {
        let c = body(
            LevelOpts {
                order: Order::RecognizedRelative,
                allow_unknown: true,
            },
            vec![section("Title"), section("Overview"), section("Status")],
        );
        let fail = "## Overview\n\nA note that arrived before its title.\n\n## Title\n\nD-XXXX — some decision.\n\n## Status\n\nopen/proposed";
        assert_eq!(
            brief(&validate(fail, &c, "docs/sample.md")),
            vec![("structure/section-order", FindingLevel::Error, Some(5))]
        );
    }

    // v05 — strict prefix + gap tail: Risks inside the prefix is out of place.
    #[test]
    fn v05_strict_prefix_gap_tail() {
        let c = body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: false,
            },
            vec![
                section("Title"),
                section("Overview"),
                section("Status"),
                gap(),
                optional(section("Appendix")),
            ],
        );
        let pass = "## Title\n\nQ2 platform review.\n\n## Overview\n\nWhere the platform stands this quarter.\n\n## Status\n\nOn track.\n\n## Risks\n\nCapacity headroom is thin.\n\n## Appendix\n\nSource dashboards.";
        assert_eq!(validate(pass, &c, "status.md"), vec![]);
        let fail = "## Title\n\nQ2 platform review.\n\n## Risks\n\nCapacity headroom is thin.\n\n## Overview\n\nWhere the platform stands this quarter.\n\n## Status\n\nOn track.\n\n## Appendix\n\nSource dashboards.";
        assert_eq!(
            brief(&validate(fail, &c, "status.md")),
            vec![("structure/section-unknown", FindingLevel::Error, Some(5))]
        );
    }

    // v05a — unknown section inside the strict prefix, verbatim, Risks on line 5.
    #[test]
    fn v05a_unknown_inside_strict_prefix() {
        let c = body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: false,
            },
            vec![
                section("Title"),
                section("Overview"),
                section("Status"),
                gap(),
                optional(section("Appendix")),
            ],
        );
        let pass = "## Title\n\nThe widget pipeline.\n\n## Overview\n\nWhat the pipeline does and why.\n\n## Status\n\nShipped.";
        assert_eq!(validate(pass, &c, "docs/sample.md"), vec![]);
        let fail = "## Title\n\nThe widget pipeline.\n\n## Risks\n\nThings that could go wrong.\n\n## Overview\n\nWhat the pipeline does and why.\n\n## Status\n\nShipped.";
        assert_eq!(
            brief(&validate(fail, &c, "docs/sample.md")),
            vec![("structure/section-unknown", FindingLevel::Error, Some(5))]
        );
    }

    // v05b — gap({min: 1, max: 2}) bounds the window: below and above both fail.
    #[test]
    fn v05b_gap_bounds() {
        let c = body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: false,
            },
            vec![
                section("Summary"),
                section("Highlights"),
                gap_bounds(Some(1), Some(2)),
                section("Sign-off"),
            ],
        );
        let pass = "## Summary\n\nRelease 4.2 ships the new ingest path.\n\n## Highlights\n\nThroughput up 30%.\n\n## Migration notes\n\nRe-run the index build once after upgrading.\n\n## Sign-off\n\nApproved by platform.";
        assert_eq!(validate(pass, &c, "release.md"), vec![]);

        // fail (doc A) — zero extras, below min: 1; the window anchors at Sign-off (line 9).
        let fail_1 = "## Summary\n\nRelease 4.2 ships the new ingest path.\n\n## Highlights\n\nThroughput up 30%.\n\n## Sign-off\n\nApproved by platform.";
        assert_eq!(
            brief(&validate(fail_1, &c, "release.md")),
            vec![("structure/gap-count", FindingLevel::Error, Some(9))]
        );

        // fail (doc B) — three extras, above max: 2.
        let fail_2 = "## Summary\n\nRelease 4.2 ships the new ingest path.\n\n## Highlights\n\nThroughput up 30%.\n\n## Migration notes\n\nRe-run the index build once after upgrading.\n\n## Known issues\n\nA handful of edge cases remain.\n\n## Rollback\n\nRevert the ingest toggle.\n\n## Sign-off\n\nApproved by platform.";
        assert_eq!(
            brief(&validate(fail_2, &c, "release.md")),
            vec![("structure/gap-count", FindingLevel::Error, Some(21))]
        );
    }

    // v06 — alias sets via oneOf: either spelling passes; no spelling → section-missing.
    #[test]
    fn v06_alias_sets_one_of() {
        let c = body(
            ORDERED_OPEN,
            vec![
                one_of(["Goal", "Goal / Problem statement"]),
                optional(section("Notes")),
            ],
        );
        let pass_1 = "## Goal\n\nShip the alias-set matcher so old and new headings both validate.\n\n## Notes\n\nMigrate stragglers to the long spelling once the validator lands.";
        assert_eq!(validate(pass_1, &c, "docs/notes/goal.md"), vec![]);
        let pass_2 = "## Goal / Problem statement\n\nShip the alias-set matcher so old and new headings both validate.";
        assert_eq!(validate(pass_2, &c, "docs/notes/goal.md"), vec![]);
        let fail = "## Aim\n\nShip the alias-set matcher so old and new headings both validate.";
        assert_eq!(
            brief(&validate(fail, &c, "docs/notes/goal.md")),
            vec![("structure/section-missing", FindingLevel::Error, None)]
        );
    }

    // v06a — no member of a required oneOf present → one section-missing for the group.
    #[test]
    fn v06a_one_of_none_present() {
        let c = body(
            ORDERED_OPEN,
            vec![one_of([
                "Goal",
                "Goal / Problem statement",
                "Objective statement",
            ])],
        );
        let pass = "# Task: tidy the widget cache\n\n## Goal / Problem statement\n\nReclaim stale cache entries so the widget index stays under the memory budget.";
        assert_eq!(validate(pass, &c, "tasks/tidy-cache.md"), vec![]);
        let fail = "# Task: tidy the widget cache\n\n## Objective\n\nReclaim stale cache entries so the widget index stays under the memory budget.";
        let out = validate(fail, &c, "tasks/tidy-cache.md");
        assert_eq!(
            brief(&out),
            vec![("structure/section-missing", FindingLevel::Error, None)]
        );
    }

    // v06b — two distinct members of one oneOf set both present → duplicate-section.
    #[test]
    fn v06b_one_of_two_members_present() {
        let c = body(
            LevelOpts {
                order: Order::RecognizedRelative,
                allow_unknown: true,
            },
            vec![one_of(["Goal", "Goal / Problem statement"])],
        );
        assert_eq!(
            validate("## Goal\nShip the validator.", &c, "note.md"),
            vec![]
        );
        let fail = "## Goal\nShip the validator.\n\n## Goal / Problem statement\nAuthors hand-format docs and drift from the house structure.";
        assert_eq!(
            brief(&validate(fail, &c, "note.md")),
            vec![("structure/duplicate-section", FindingLevel::Error, Some(4))]
        );
    }

    // v09b — required ^anchor absent: content leaf fine, only the block-id removed.
    #[test]
    fn v09b_required_anchor_absent() {
        let c = body(
            LevelOpts::default(),
            vec![section_with(
                "Summary",
                SectionOpts {
                    anchor: Some("summary".into()),
                    content: Some(SectionContent::Single(LeafSpec::max_words(120.0))),
                    ..Default::default()
                },
            )],
        );
        let pass = "## Summary\n\nThis decision adopts a generic TypeScript contract library for validating the\nstructure of our markdown documents. Frontmatter stays in Zod; section sequence\nand nesting move to a combinator grammar; content leaves reuse Zod.\n^summary";
        assert_eq!(validate(pass, &c, "docs/README.md"), vec![]);
        let fail = "## Summary\n\nThis decision adopts a generic TypeScript contract library for validating the\nstructure of our markdown documents. Frontmatter stays in Zod; section sequence\nand nesting move to a combinator grammar; content leaves reuse Zod.";
        assert_eq!(
            brief(&validate(fail, &c, "docs/README.md")),
            vec![("structure/anchor-missing", FindingLevel::Error, Some(1))]
        );
    }

    // v14 — nested children: the child grammar is strict; swapped H3s are out of order.
    #[test]
    fn v14_nested_children_subsections() {
        let c = body(
            LevelOpts {
                order: Order::RecognizedRelative,
                allow_unknown: true,
            },
            vec![section_with(
                "Decision",
                SectionOpts {
                    children: Some(sections(
                        LevelOpts {
                            order: Order::Strict,
                            allow_unknown: true,
                        },
                        vec![section("Components"), section("Resolution")],
                    )),
                    ..Default::default()
                },
            )],
        );
        let pass = "## Decision\n\nWe split the engine from the SDLC integration.\n\n### Components\n\nThe generic `markdown-contract` package and the per-entity `contract.ts`.\n\n### Resolution\n\nShip the engine standalone; SDLC consumes it as data.";
        assert_eq!(validate(pass, &c, "decision.md"), vec![]);
        let fail = "## Decision\n\nWe split the engine from the SDLC integration.\n\n### Resolution\n\nShip the engine standalone; SDLC consumes it as data.\n\n### Components\n\nThe generic `markdown-contract` package and the per-entity `contract.ts`.";
        assert_eq!(
            brief(&validate(fail, &c, "decision.md")),
            vec![("structure/section-order", FindingLevel::Error, Some(5))]
        );
    }

    // v14a — an H4 under an H2 skips H3 → structure/heading-depth-jump (warn) at line 5.
    #[test]
    fn v14a_skipped_heading_level() {
        let c = body(
            LevelOpts {
                order: Order::RecognizedRelative,
                allow_unknown: true,
            },
            vec![section_with(
                "Decision",
                SectionOpts {
                    children: Some(sections(
                        LevelOpts {
                            order: Order::Strict,
                            allow_unknown: true,
                        },
                        vec![section_with(
                            "Components",
                            SectionOpts {
                                content: Some(SectionContent::Single(LeafSpec::table())),
                                ..Default::default()
                            },
                        )],
                    )),
                    ..Default::default()
                },
            )],
        );
        let pass = "## Decision\n\nWe adopt the generic contract library.\n\n### Components\n\n| # | Component | Resolution |\n| - | --------- | ---------- |\n| 1 | engine    | markdown-contract |";
        assert_eq!(validate(pass, &c, "docs/README.md"), vec![]);
        let fail = "## Decision\n\nWe adopt the generic contract library.\n\n#### Components\n\n| # | Component | Resolution |\n| - | --------- | ---------- |\n| 1 | engine    | markdown-contract |";
        assert_eq!(
            brief(&validate(fail, &c, "docs/README.md")),
            vec![("structure/heading-depth-jump", FindingLevel::Warn, Some(5))]
        );
    }

    // v17 — node-level custom rule: Summary must mention "outcome"; fires at the heading.
    #[test]
    fn v17_node_level_custom_rule() {
        let build = || {
            body(
                LevelOpts {
                    order: Order::RecognizedRelative,
                    allow_unknown: true,
                },
                vec![section_with(
                    "Summary",
                    SectionOpts {
                        rules: vec![rule("summary/mentions-outcome", |node, ctx| {
                            let text = node
                                .blocks
                                .iter()
                                .filter_map(|b| match b {
                                    crate::tree::BlockNode::Paragraph { text, .. } => {
                                        Some(text.as_str())
                                    }
                                    _ => None,
                                })
                                .collect::<Vec<_>>()
                                .join(" ")
                                .to_lowercase();
                            if text.contains("outcome") {
                                vec![]
                            } else {
                                vec![
                                    ctx.finding(
                                        FindingSpec::new(
                                            "summary/mentions-outcome",
                                            "Summary must mention the decision outcome",
                                        )
                                        .level(FindingLevel::Error)
                                        .pos(node.pos),
                                    ),
                                ]
                            }
                        })],
                        ..Default::default()
                    },
                )],
            )
        };
        let pass = "## Summary\n\nThis decision adopts a combinator grammar over flat schema lists. The outcome is a single\nvalidation pass that localizes findings to source lines.";
        assert_eq!(validate(pass, &build(), "docs/doc.md"), vec![]);
        let fail = "## Summary\n\nThis decision adopts a combinator grammar over flat schema lists. It runs in a single\nvalidation pass that localizes findings to source lines.";
        assert_eq!(
            brief(&validate(fail, &build(), "docs/doc.md")),
            vec![("summary/mentions-outcome", FindingLevel::Error, Some(1))]
        );
    }

    // ── Beyond the ported fixtures: the remaining structure ids ─────────────────────

    #[test]
    fn key_collision_when_two_headings_share_a_camel_key() {
        let c = body(ORDERED_OPEN, vec![section("Files to touch")]);
        let fail = "## Files to touch\n\na\n\n## Files To Touch\n\nb\n";
        assert_eq!(
            brief(&validate(fail, &c, "note.md")),
            vec![("structure/key-collision", FindingLevel::Error, Some(5))]
        );
    }

    #[test]
    fn kind_gate_block_missing_and_block_kind() {
        let c = body(
            ORDERED_OPEN,
            vec![section_with(
                "Components",
                SectionOpts {
                    content: Some(SectionContent::Single(LeafSpec::table())),
                    ..Default::default()
                },
            )],
        );
        // No block at all → block-missing at the heading.
        assert_eq!(
            brief(&validate("## Components\n", &c, "d.md")),
            vec![("structure/block-missing", FindingLevel::Error, Some(1))]
        );
        // A paragraph where a table is declared → block-kind at the block.
        let out = validate("## Components\n\nJust prose.\n", &c, "d.md");
        assert_eq!(
            brief(&out),
            vec![("structure/block-kind", FindingLevel::Error, Some(3))]
        );
        assert_eq!(
            out[0].message,
            "block in section ‘Components’ is a paragraph; expected a table"
        );
    }

    #[test]
    fn repeatable_slot_admits_peers_and_enforces_bounds() {
        let repeatable = |min, max| {
            body(
                LevelOpts {
                    order: Order::None,
                    allow_unknown: true,
                },
                vec![section_with(
                    "Entry",
                    SectionOpts {
                        repeatable: true,
                        min,
                        max,
                        ..Default::default()
                    },
                )],
            )
        };
        // Peers are the collection the slot admits — no duplicate-section.
        assert_eq!(
            validate(
                "## Entry\n\na\n\n## Entry\n\nb\n",
                &repeatable(None, None),
                "r.md"
            ),
            vec![]
        );
        // max: 1 bites at the first surplus occurrence (line 5).
        assert_eq!(
            brief(&validate(
                "## Entry\n\na\n\n## Entry\n\nb\n",
                &repeatable(None, Some(1)),
                "r.md"
            )),
            vec![("structure/repeat-count", FindingLevel::Error, Some(5))]
        );
        // min: 3 bites once present, pinned to the first occurrence.
        assert_eq!(
            brief(&validate(
                "## Entry\n\na\n\n## Entry\n\nb\n",
                &repeatable(Some(3), None),
                "r.md"
            )),
            vec![("structure/repeat-count", FindingLevel::Error, Some(1))]
        );
        // Absent entirely: absence is section-missing, not a count.
        assert_eq!(
            brief(&validate(
                "## Other\n\nx\n",
                &repeatable(Some(1), None),
                "r.md"
            )),
            vec![("structure/section-missing", FindingLevel::Error, None)]
        );
    }

    #[test]
    fn stray_unknown_on_gapless_unordered_level_forbidding_unknowns() {
        let c = body(
            LevelOpts {
                order: Order::None,
                allow_unknown: false,
            },
            vec![section("Overview")],
        );
        let fail = "## Overview\n\nok\n\n## Surprise\n\nnot declared\n";
        assert_eq!(
            brief(&validate(fail, &c, "note.md")),
            vec![("structure/section-unknown", FindingLevel::Error, Some(5))]
        );
    }

    // ── strict: a section whose slot the walk already passed (the TS strict-order fix) ──

    fn strict(specs: Vec<Spec>) -> Contract {
        body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: false,
            },
            specs,
        )
    }

    fn repeatable(name: &str) -> Spec {
        section_with(
            name,
            SectionOpts {
                repeatable: true,
                ..Default::default()
            },
        )
    }

    fn ids(findings: &[Finding]) -> Vec<&str> {
        findings.iter().map(|f| f.id.as_str()).collect()
    }

    #[test]
    fn strict_an_optional_section_after_a_later_one_is_out_of_order() {
        let c = strict(vec![optional(section("A")), section("B")]);
        assert_eq!(
            brief(&validate("## B\n\n## A\n", &c, "s.md")),
            vec![("structure/section-order", FindingLevel::Error, Some(3))]
        );
    }

    #[test]
    fn strict_a_filled_repeatable_section_after_a_later_one_is_out_of_order() {
        let c = strict(vec![repeatable("R"), section("B")]);
        assert_eq!(
            brief(&validate("## R\n\n## B\n\n## R\n", &c, "s.md")),
            vec![("structure/section-order", FindingLevel::Error, Some(5))]
        );
    }

    #[test]
    fn strict_a_declared_section_after_a_gap_is_not_counted_toward_it() {
        let c = strict(vec![
            optional(section("A")),
            gap_bounds(None, Some(1)),
            section("B"),
        ]);
        assert_eq!(
            ids(&validate("## X\n\n## A\n\n## B\n", &c, "s.md")),
            vec!["structure/section-order"]
        );
    }

    #[test]
    fn strict_a_required_section_reported_early_is_not_reported_twice() {
        let c = strict(vec![section("A"), section("B")]);
        assert_eq!(
            ids(&validate("## B\n\n## A\n", &c, "s.md")),
            vec!["structure/section-order"]
        );
    }

    #[test]
    fn strict_a_repeatable_section_reached_past_a_skipped_optional_may_repeat() {
        let c = strict(vec![optional(section("A")), optional(repeatable("R"))]);
        assert!(validate("## R\n\n## R\n", &c, "s.md").is_empty());
    }

    #[test]
    fn strict_a_non_repeatable_section_reached_past_a_skipped_optional_repeated_is_a_duplicate() {
        let c = strict(vec![optional(section("A")), optional(section("B"))]);
        assert_eq!(
            ids(&validate("## B\n\n## B\n", &c, "s.md")),
            vec!["structure/duplicate-section"]
        );
    }

    // ── strict: an unknown section does not move the walk past declared slots ──
    // The repro and a real order error with unknown sections between are corpus fixture v39.

    fn strict_open(specs: Vec<Spec>) -> Contract {
        body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: true,
            },
            specs,
        )
    }

    #[test]
    fn strict_several_optional_sections_after_unknown_ones_pass() {
        let c = strict_open(vec![
            section("A"),
            optional(section("B")),
            optional(section("C")),
            optional(section("D")),
        ]);
        let source = "## A\n\n## X\n\n## B\n\n## Y\n\n## Z\n\n## D\n";
        assert!(validate(source, &c, "s.md").is_empty());
    }

    #[test]
    fn strict_a_filled_repeatable_section_repeated_after_an_unknown_one_passes() {
        let c = strict_open(vec![section("A"), repeatable("R"), optional(section("D"))]);
        let source = "## A\n\n## R\n\n## X\n\n## R\n\n## D\n";
        assert!(validate(source, &c, "s.md").is_empty());
    }

    #[test]
    fn strict_a_required_section_after_an_unknown_one_passes() {
        let c = strict_open(vec![section("A"), optional(section("B")), section("D")]);
        assert!(validate("## A\n\n## X\n\n## D\n", &c, "s.md").is_empty());
    }

    #[test]
    fn strict_closed_reports_the_unknown_section_only() {
        let c = strict(vec![section("A"), section("B"), optional(section("D"))]);
        let findings = validate("## A\n\n## B\n\n## X\n\n## D\n", &c, "s.md");
        assert_eq!(
            brief(&findings),
            vec![("structure/section-unknown", FindingLevel::Error, Some(5))]
        );
        assert_eq!(
            findings[0].message,
            "unexpected section ‘X’ after the declared sequence"
        );
    }

    #[test]
    fn strict_an_unknown_section_still_moves_the_walk_to_a_gap() {
        let c = strict_open(vec![
            section("A"),
            optional(section("B")),
            gap_bounds(None, Some(1)),
            section("D"),
        ]);
        assert!(validate("## A\n\n## X\n\n## D\n", &c, "s.md").is_empty());
        assert_eq!(
            ids(&validate("## A\n\n## X\n\n## Y\n\n## D\n", &c, "s.md")),
            vec!["structure/gap-count"]
        );
    }

    // The gap cases. The pass case and a real order error across a gap are corpus fixture
    // v39a.

    #[test]
    fn strict_an_optional_section_after_an_unknown_one_with_a_trailing_gap_passes() {
        let c = strict_open(vec![section("A"), optional(section("B")), gap()]);
        assert!(validate("## A\n\n## X\n\n## B\n", &c, "s.md").is_empty());
    }

    #[test]
    fn strict_unknown_sections_before_a_skipped_optional_do_not_count_toward_the_gap() {
        let c = strict_open(vec![
            section("A"),
            optional(section("B")),
            gap_bounds(None, Some(1)),
            section("D"),
        ]);
        // X and Y come before B, so only Z is in the gap.
        let source = "## A\n\n## X\n\n## Y\n\n## B\n\n## Z\n\n## D\n";
        assert!(validate(source, &c, "s.md").is_empty());
    }

    #[test]
    fn strict_closed_with_a_gap_ahead_the_unknown_is_in_the_gap_so_b_is_out_of_order() {
        let c = strict(vec![
            section("A"),
            optional(section("B")),
            gap(),
            section("D"),
        ]);
        assert_eq!(
            brief(&validate("## A\n\n## X\n\n## B\n\n## D\n", &c, "s.md")),
            vec![("structure/section-order", FindingLevel::Error, Some(5))]
        );
    }

    #[test]
    fn strict_closed_at_a_required_slot_reports_the_unknown_in_the_strict_prefix() {
        let c = strict(vec![section("A"), optional(section("B")), section("C")]);
        let findings = validate("## A\n\n## X\n\n## B\n\n## C\n", &c, "s.md");
        assert_eq!(
            brief(&findings),
            vec![("structure/section-unknown", FindingLevel::Error, Some(3))]
        );
        assert_eq!(
            findings[0].message,
            "unexpected section ‘X’ in the strict prefix; extras are only permitted after a gap"
        );
    }

    #[test]
    fn strict_a_required_slot_before_a_gap_stops_the_unknown_section_as_on_main() {
        let specs = || {
            vec![
                section("A"),
                optional(section("B")),
                section("C"),
                gap(),
                section("D"),
            ]
        };
        let source = "## A\n\n## X\n\n## C\n\n## D\n";
        assert!(validate(source, &strict_open(specs()), "s.md").is_empty());
        assert_eq!(
            brief(&validate(source, &strict(specs()), "s.md")),
            vec![("structure/section-unknown", FindingLevel::Error, Some(3))]
        );
    }

    // ── anyOrder groups ──────────────────────────────────────────────────────────────

    /// One `## <heading>\n\nx\n` section per heading, as the TS unit tests build them.
    fn doc(headings: &[&str]) -> String {
        headings
            .iter()
            .map(|h| format!("## {h}\n\nx\n"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// `(id, section, line)` per finding.
    fn found(c: &Contract, headings: &[&str]) -> Vec<(String, Option<String>, Option<u32>)> {
        validate(&doc(headings), c, "fixture.md")
            .into_iter()
            .map(|f| (f.id, f.section, f.pos.map(|p| p.line)))
            .collect()
    }

    fn finding(
        id: &str,
        section: &str,
        line: Option<u32>,
    ) -> (String, Option<String>, Option<u32>) {
        (id.to_string(), Some(section.to_string()), line)
    }

    fn strict_group(allow_unknown: bool) -> Contract {
        body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown,
            },
            vec![
                section("A"),
                section("B"),
                section("C"),
                any_order(vec![optional(section("W1")), optional(section("W2"))]),
                section("Z"),
            ],
        )
    }

    #[test]
    fn any_order_members_may_come_in_either_order() {
        let c = strict_group(false);
        assert_eq!(found(&c, &["A", "B", "C", "W1", "W2", "Z"]), vec![]);
        assert_eq!(found(&c, &["A", "B", "C", "W2", "W1", "Z"]), vec![]);
        assert_eq!(found(&c, &["A", "B", "C", "Z"]), vec![]);
    }

    #[test]
    fn any_order_repeat_is_a_duplicate_on_the_repeat() {
        let c = strict_group(false);
        assert_eq!(
            found(&c, &["A", "B", "C", "W1", "W1", "Z"]),
            vec![finding("structure/duplicate-section", "W1", Some(17))]
        );
        // A repeat after a later section is only the duplicate, not also out of order.
        assert_eq!(
            found(&c, &["A", "B", "C", "W1", "W2", "Z", "W1"]),
            vec![finding("structure/duplicate-section", "W1", Some(25))]
        );
    }

    #[test]
    fn any_order_required_member_absent_is_missing() {
        let c = body(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: true,
            },
            vec![
                section("A"),
                any_order(vec![section("W1"), section("W2")]),
                section("Z"),
            ],
        );
        assert_eq!(
            found(&c, &["A", "W2", "Z"]),
            vec![finding("structure/section-missing", "W1", None)]
        );
    }

    #[test]
    fn any_order_member_outside_the_group_position_is_out_of_order() {
        let c = strict_group(false);
        assert_eq!(
            found(&c, &["A", "B", "C", "W1", "Z", "W2"]),
            vec![finding("structure/section-order", "W2", Some(21))]
        );
        assert_eq!(
            found(&c, &["A", "B", "W1", "C", "W2", "Z"]),
            vec![finding("structure/section-order", "W1", Some(9))]
        );
    }

    #[test]
    fn any_order_unknown_between_members_is_as_between_adjacent_slots() {
        assert_eq!(
            found(&strict_group(false), &["A", "B", "C", "W1", "X", "W2", "Z"]),
            vec![finding("structure/section-unknown", "X", Some(17))]
        );
        assert_eq!(
            found(&strict_group(true), &["A", "B", "C", "W1", "X", "W2", "Z"]),
            vec![]
        );
    }

    #[test]
    fn any_order_unknown_between_required_members_stays_in_the_group_before_a_gap() {
        let with_gap = |allow_unknown: bool, g: Spec| {
            body(
                LevelOpts {
                    order: Order::Strict,
                    allow_unknown,
                },
                vec![
                    section("S0"),
                    any_order(vec![section("A"), section("B")]),
                    g,
                    section("S2"),
                ],
            )
        };
        let headings = ["S0", "A", "X", "B", "S2"];
        assert_eq!(
            found(&with_gap(false, gap()), &headings),
            vec![finding("structure/section-unknown", "X", Some(9))]
        );
        // The gap does not take the section, so it is not counted against the gap's bound.
        assert_eq!(
            found(&with_gap(false, gap_bounds(None, Some(0))), &headings),
            vec![finding("structure/section-unknown", "X", Some(9))]
        );
        assert_eq!(found(&with_gap(true, gap()), &headings), vec![]);
        // Once every required member has a section, the gap takes what follows.
        assert_eq!(
            found(&with_gap(false, gap()), &["S0", "A", "B", "X", "S2"]),
            vec![]
        );
    }

    #[test]
    fn any_order_under_recognized_relative_keeps_the_group_place() {
        let c = body(
            LevelOpts {
                order: Order::RecognizedRelative,
                allow_unknown: true,
            },
            vec![
                section("A"),
                any_order(vec![section("W1"), section("W2")]),
                section("Z"),
            ],
        );
        assert_eq!(found(&c, &["A", "W2", "X", "W1", "Z"]), vec![]);
        assert_eq!(
            found(&c, &["A", "W2", "Z", "W1"]),
            vec![finding("structure/section-order", "W1", Some(13))]
        );
    }

    #[test]
    fn any_order_member_keeps_its_options_and_the_group_hint_falls_back() {
        let c = body(
            ORDERED_OPEN,
            vec![any_order_with(
                vec![
                    section_with(
                        "W1",
                        SectionOpts {
                            content: Some(SectionContent::Single(LeafSpec::list())),
                            ..Default::default()
                        },
                    ),
                    section_with(
                        "W2",
                        SectionOpts {
                            description: Some("own".into()),
                            ..Default::default()
                        },
                    ),
                ],
                AnyOrderOpts {
                    description: Some("group".into()),
                },
            )],
        );
        let got: Vec<(String, Option<String>, Option<String>)> =
            validate(&doc(&["W1"]), &c, "fixture.md")
                .into_iter()
                .map(|f| (f.id, f.section, f.hint))
                .collect();
        assert_eq!(
            got,
            vec![
                (
                    "structure/section-missing".to_string(),
                    Some("W2".to_string()),
                    Some("own".to_string())
                ),
                (
                    "structure/block-kind".to_string(),
                    Some("W1".to_string()),
                    Some("group".to_string())
                ),
            ]
        );
    }

    // extraBlocks: error reports each block no content leaf reads, on its own line.
    #[test]
    fn extra_blocks_reports_blocks_no_leaf_reads() {
        let with = |content: Option<SectionContent>, extra_blocks| {
            body(
                ORDERED_OPEN,
                vec![section_with(
                    "W",
                    SectionOpts {
                        content,
                        extra_blocks,
                        ..Default::default()
                    },
                )],
            )
        };
        let single = || Some(SectionContent::Single(LeafSpec::list()));
        let doc = "## W\n\n- a\n\ntext\n\n- b\n";
        assert_eq!(
            validate(doc, &with(single(), ExtraBlocks::Ignore), "w.md"),
            vec![]
        );
        let out = validate(doc, &with(single(), ExtraBlocks::Error), "w.md");
        assert_eq!(
            brief(&out),
            vec![
                ("structure/extra-block", FindingLevel::Error, Some(5)),
                ("structure/extra-block", FindingLevel::Error, Some(7)),
            ]
        );
        assert_eq!(out[0].section.as_deref(), Some("W"));
        assert_eq!(
            out[0].message,
            "paragraph in section ‘W’ is not declared in its content"
        );

        // The block the leaf reads is never extra, even of the wrong kind.
        assert_eq!(
            brief(&validate(
                "## W\n\ntext\n\n- a\n",
                &with(single(), ExtraBlocks::Error),
                "w.md"
            )),
            vec![
                ("structure/block-kind", FindingLevel::Error, Some(3)),
                ("structure/extra-block", FindingLevel::Error, Some(5)),
            ]
        );

        // Anchored leaves read their anchored blocks; any other block is extra.
        let anchored = Some(SectionContent::Anchored(vec![
            ("opts".into(), LeafSpec::table()),
            ("risks".into(), LeafSpec::list()),
        ]));
        assert_eq!(
            brief(&validate(
                "## W\n\nIntro.\n\n| A |\n| - |\n| 1 |\n^opts\n\n- r\n^risks\n",
                &with(anchored, ExtraBlocks::Error),
                "w.md"
            )),
            vec![("structure/extra-block", FindingLevel::Error, Some(3))]
        );

        // With no content, every block is extra.
        assert_eq!(
            brief(&validate(doc, &with(None, ExtraBlocks::Error), "w.md")),
            vec![
                ("structure/extra-block", FindingLevel::Error, Some(3)),
                ("structure/extra-block", FindingLevel::Error, Some(5)),
                ("structure/extra-block", FindingLevel::Error, Some(7)),
            ]
        );
    }

    // orNone: a paragraph that says there is nothing stands in for a list or table leaf.
    #[test]
    fn or_none_accepts_a_none_paragraph_in_place_of_the_block() {
        let list_of = |or_none: Option<Vec<&str>>| {
            let leaf = LeafSpec::list_with(ListConfig {
                min_items: Some(1.0),
                ..Default::default()
            });
            match or_none {
                Some(words) => leaf.or_none(words),
                None => leaf,
            }
        };
        let with = |content: SectionContent| {
            body(
                ORDERED_OPEN,
                vec![section_with(
                    "W",
                    SectionOpts {
                        content: Some(content),
                        ..Default::default()
                    },
                )],
            )
        };
        let none = || with(SectionContent::Single(list_of(Some(vec!["None"]))));
        let ids = |doc: &str, c: &Contract| -> Vec<String> {
            validate(doc, c, "w.md").into_iter().map(|f| f.id).collect()
        };
        for text in ["None.", "none", "  NONE.  ", "_None._", "None ."] {
            assert!(
                ids(&format!("## W\n\n{text}\n"), &none()).is_empty(),
                "{text}"
            );
        }
        for text in ["None..", "Nothing yet.", "N/A"] {
            assert_eq!(
                ids(&format!("## W\n\n{text}\n"), &none()),
                ["structure/block-kind"],
                "{text}"
            );
        }
        // Without orNone the paragraph is the wrong kind.
        assert_eq!(
            ids(
                "## W\n\nNone.\n",
                &with(SectionContent::Single(list_of(None)))
            ),
            ["structure/block-kind"]
        );
        // A list of words replaces None, and each word is read the same way.
        let custom = with(SectionContent::Single(list_of(Some(vec![
            "N/A.", "Nothing",
        ]))));
        assert!(ids("## W\n\nn/a\n", &custom).is_empty());
        assert!(ids("## W\n\nNothing.\n", &custom).is_empty());
        assert_eq!(ids("## W\n\nNone.\n", &custom), ["structure/block-kind"]);
        // A real list is still checked.
        assert_eq!(ids("## W\n\n- a\n", &none()), Vec::<String>::new());
        // A table leaf, and an anchored leaf in a content record.
        let table = with(SectionContent::Single(
            LeafSpec::table_with(TableConfig {
                columns: vec!["A".into()],
                min_rows: Some(1.0),
                ..Default::default()
            })
            .or_none(["None"]),
        ));
        assert!(ids("## W\n\nNone.\n", &table).is_empty());
        let anchored = with(SectionContent::Anchored(vec![(
            "risks".into(),
            list_of(Some(vec!["None"])),
        )]));
        assert!(ids("## W\n\nNone. ^risks\n", &anchored).is_empty());
        assert_eq!(
            ids("## W\n\nLater. ^risks\n", &anchored),
            ["structure/block-kind"]
        );
    }

    // `label` reads the block after a label paragraph: a list after `Sources read:`, a
    // one-line answer that `or_none` accepts, block-missing with the label in the message,
    // and label paragraphs that are not extra blocks.
    #[test]
    fn a_labelled_leaf_reads_the_block_after_its_label() {
        let evidence = |extra_blocks| {
            body(
                ORDERED_OPEN,
                vec![section_with(
                    "Evidence",
                    SectionOpts {
                        content: Some(SectionContent::Anchored(vec![
                            (
                                "sources".into(),
                                LeafSpec::list_with(ListConfig {
                                    min_items: Some(1.0),
                                    ..Default::default()
                                })
                                .labelled("Sources read"),
                            ),
                            (
                                "searches".into(),
                                LeafSpec::list()
                                    .or_none(["None"])
                                    .labelled("Searches that returned nothing"),
                            ),
                        ])),
                        extra_blocks,
                        ..Default::default()
                    },
                )],
            )
        };
        let brief_of = |doc: &str, extra_blocks| -> Vec<(String, Option<u32>)> {
            validate(doc, &evidence(extra_blocks), "e.md")
                .into_iter()
                .map(|f| (f.id, f.pos.map(|p| p.line)))
                .collect()
        };
        let pass =
            "## Evidence\n\nSources read:\n\n- a ticket\n\nSearches that returned nothing: None.\n";
        assert!(brief_of(pass, ExtraBlocks::Error).is_empty());
        let bold = "## Evidence\n\n**Sources read**\n\n<!-- c -->\n\n- a\n\nSearches that returned nothing:\n\nNone.\n";
        assert!(brief_of(bold, ExtraBlocks::Error).is_empty());

        let missing = validate(
            "## Evidence\n\nSources:\n\n- a\n\nSearches that returned nothing: None.\n",
            &evidence(ExtraBlocks::Ignore),
            "e.md",
        );
        assert_eq!(
            brief(&missing),
            vec![("structure/block-missing", FindingLevel::Error, Some(1))]
        );
        assert_eq!(
            missing[0].message,
            "section ‘Evidence’ is missing the label ‘Sources read’ for a list block"
        );

        let empty = validate(
            "## Evidence\n\nSearches that returned nothing: None.\n\nSources read:\n",
            &evidence(ExtraBlocks::Ignore),
            "e.md",
        );
        assert_eq!(
            brief(&empty),
            vec![("structure/block-missing", FindingLevel::Error, Some(5))]
        );
        assert_eq!(
            empty[0].message,
            "section ‘Evidence’ has no list block after the label ‘Sources read’"
        );

        // A one-line answer the leaf does not take falls through to the next block: none
        // here, and the list after `Sources read: listed below.`.
        assert_eq!(
            brief_of(
                "## Evidence\n\nSources read:\n\n- a\n\nSearches that returned nothing: later.\n",
                ExtraBlocks::Ignore
            ),
            vec![("structure/block-missing".to_string(), Some(7))]
        );
        assert!(
            brief_of(
                "## Evidence\n\nSources read: listed below.\n\n- a\n\nSearches that returned nothing: None.\n",
                ExtraBlocks::Error
            )
            .is_empty()
        );
        assert_eq!(
            brief_of(
                "## Evidence\n\nIntro.\n\nSources read:\n\n- a\n\n* b\n\nSearches that returned nothing: None.\n",
                ExtraBlocks::Error
            ),
            vec![
                ("structure/extra-block".to_string(), Some(3)),
                ("structure/extra-block".to_string(), Some(9)),
            ]
        );
    }
}
