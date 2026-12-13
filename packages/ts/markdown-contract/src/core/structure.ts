/**
 * The structure plane: matches the section tree against the body grammar.
 *
 * `matchStructure(tree, body, ctx)` walks the section tree against each level's ordered
 * `Spec[]`, and the `children` below, and reports the `structure/*` findings:
 *
 *   - section presence         — `structure/section-missing`
 *   - order                    — `structure/section-order` (from `order` and gaps)
 *   - undeclared sections      — `structure/section-unknown` (under `allowUnknown: false`)
 *   - gap counts               — `structure/gap-count`
 *   - repeat counts            — `structure/repeat-count`
 *   - duplicates and aliases   — `structure/duplicate-section`
 *   - camelCase collisions     — `structure/key-collision`
 *   - block kind               — `structure/block-missing`, `structure/block-kind`
 *   - blocks no leaf reads     — `structure/extra-block` (under `extraBlocks: "error"`)
 *   - anchors                  — `structure/anchor-missing`
 *   - section rules            — each `rule(...)` runs here
 *
 * Whether a block is present and of the right kind is structure. The block's data is content.
 * This plane reads a leaf's kind and the options that decide which block stands for it (`label`
 * and `orNone`). It never runs a Zod schema.
 *
 * Hints: each level's hint is its own `description`, else the one inherited from above, and it
 * is passed down. A finding about a slot uses the slot's description first. Findings are made
 * through a `withHint` `Ctx`, so a contract with no descriptions gives findings with no `hint`
 * key.
 */
import { toCamelKey } from './camel.js'
import { withHint } from './registry.js'
import {
  bindLeaves,
  bindSlots,
  extraBlocks,
  type LeafBinding,
  type Slot,
  type SlotBinding,
  slotHint,
  slotIndexFor,
  slotsOf,
  unwrapSpec,
} from './slots.js'
import type {
  BlockKind,
  Ctx,
  Finding,
  GapSpec,
  LeafSpec,
  SectionNode,
  SectionOpts,
  SectionSeq,
  Spec,
} from './types.js'

// ── Reading the specs ──────────────────────────────────────────────────────

/** True when `name` matches a repeatable slot, so a repeat of it is allowed. */
function isRepeatableName(slots: Slot[], name: string): boolean {
  return slots.some((s) => s.repeatable && s.names.includes(name))
}

// ── Matching one level ──────────────────────────────────────────────────────────

/** A document section and the slot it matches, from the shared resolver (`slots.ts`). */
type Assigned = SlotBinding

/**
 * Reports repeated headings and camelCase key collisions at one level. A heading that matches
 * a repeatable slot may repeat, so it gets neither `structure/duplicate-section` nor
 * `structure/key-collision`. Every other heading must be unique at its level.
 */
function checkDuplicateHeadings(
  nodes: SectionNode[],
  slots: Slot[],
  ctx: Ctx,
  out: Finding[],
): void {
  const seenName = new Map<string, SectionNode>()
  const seenKey = new Map<string, string>() // camelKey → first heading text
  for (const node of nodes) {
    if (seenName.has(node.name)) {
      if (!isRepeatableName(slots, node.name)) {
        out.push(
          ctx.finding({
            id: 'structure/duplicate-section',
            section: node.name,
            message: `duplicate section ‘${node.name}’; a heading must not repeat at one level`,
            pos: node.pos,
          }),
        )
      }
      continue // its key is already recorded
    }
    seenName.set(node.name, node)
    const key = toCamelKey(node.name)
    if (key === '') continue
    const firstHeading = seenKey.get(key)
    if (firstHeading === undefined) {
      seenKey.set(key, node.name)
    } else if (firstHeading !== node.name && !isRepeatableName(slots, node.name)) {
      out.push(
        ctx.finding({
          id: 'structure/key-collision',
          section: node.name,
          message: `‘${node.name}’ and ‘${firstHeading}’ collapse to the same key ‘${key}’; headings must yield distinct keys at one level`,
          pos: node.pos,
        }),
      )
    }
  }
}

/**
 * Reports a repeatable slot whose number of occurrences is outside its `min` or `max`
 * (`structure/repeat-count`). The `max` finding is placed on the first extra occurrence. The
 * `min` check applies only when the slot is present. A required slot with no occurrences gets
 * `structure/section-missing` instead.
 */
function checkRepeatBounds(
  nodes: SectionNode[],
  slots: Slot[],
  ctx: Ctx,
  out: Finding[],
  levelHint: string | undefined,
): void {
  for (const slot of slots) {
    if (!slot.repeatable) continue
    if (slot.min === undefined && slot.max === undefined) continue
    emitRepeatBound(slot, nodes, withHint(ctx, slotHint(slot, levelHint)), out)
  }
}

/** Reports `structure/repeat-count` for one repeatable slot, as `checkRepeatBounds` describes. */
function emitRepeatBound(slot: Slot, nodes: SectionNode[], ctx: Ctx, out: Finding[]): void {
  const matches = nodes.filter((n) => slot.names.includes(n.name))
  const count = matches.length
  const label = slot.names.join('’ / ‘')
  if (slot.max !== undefined && count > slot.max) {
    const offender = matches[slot.max] // the first extra occurrence
    out.push(
      ctx.finding({
        id: 'structure/repeat-count',
        message: `repeatable section ‘${label}’ occurs ${count} times; expected at most ${slot.max}`,
        ...(offender ? { section: offender.name, pos: offender.pos } : {}),
      }),
    )
  } else if (slot.min !== undefined && count > 0 && count < slot.min) {
    const first = matches[0]
    out.push(
      ctx.finding({
        id: 'structure/repeat-count',
        message: `repeatable section ‘${label}’ occurs ${count} times; expected at least ${slot.min}`,
        ...(first ? { section: first.name, pos: first.pos } : {}),
      }),
    )
  }
}

/**
 * Matches one level: `nodes` (the sibling sections at this depth) against `seq`. Adds findings
 * to `out`, then checks the `children` of declared sections. `inheritedHint` is the nearest
 * description above this level. The level's own `opts.description`, if any, replaces it for
 * everything below.
 */
function matchLevel(
  nodes: SectionNode[],
  seq: SectionSeq,
  ctx: Ctx,
  out: Finding[],
  inheritedHint?: string,
): void {
  const specs = seq.specs
  const order = seq.opts.order ?? 'none'
  const allowUnknown = seq.opts.allowUnknown ?? true
  const slots = slotsOf(specs)
  const levelHint = seq.opts.description ?? inheritedHint
  const lctx = withHint(ctx, levelHint)

  checkDuplicateHeadings(nodes, slots, lctx, out)

  // Match each section to the first slot that names it.
  const assigned: Assigned[] = bindSlots(nodes, slots)

  checkAliasAmbiguity(assigned, slots, lctx, out)
  checkMissingSlots(assigned, slots, ctx, out, levelHint)
  checkRepeatBounds(nodes, slots, ctx, out, levelHint)
  checkOrderAndUnknowns(order, allowUnknown, nodes, specs, slots, assigned, lctx, out)
  runPresentSlotChecks(assigned, slots, ctx, out, levelHint)
}

/**
 * Reports a second, different spelling of a slot with several names (a `oneOf` or
 * `section([...])`) when the slot is already filled.
 */
function checkAliasAmbiguity(assigned: Assigned[], slots: Slot[], ctx: Ctx, out: Finding[]): void {
  const slotBoundBy = new Map<number, string>() // slotIdx → the heading that filled it first
  for (const a of assigned) {
    if (a.slotIdx === null) continue
    const slot = slots[a.slotIdx]!
    if (slot.repeatable) continue // a repeatable slot accepts every spelling
    if (slot.names.length <= 1) continue // checkDuplicateHeadings covers a single spelling
    const boundHeading = slotBoundBy.get(a.slotIdx)
    if (boundHeading === undefined) {
      slotBoundBy.set(a.slotIdx, a.node.name)
    } else if (boundHeading !== a.node.name) {
      out.push(
        ctx.finding({
          id: 'structure/duplicate-section',
          section: a.node.name,
          message: `‘${a.node.name}’ is a second spelling of an alias set already filled by ‘${boundHeading}’; supply exactly one`,
          pos: a.node.pos,
        }),
      )
    }
  }
}

/**
 * Reports each required slot that no section filled (`structure/section-missing`). A missing
 * section has no line of its own, so the finding has no `pos`. Its `section` is the slot's first
 * declared name.
 */
function checkMissingSlots(
  assigned: Assigned[],
  slots: Slot[],
  ctx: Ctx,
  out: Finding[],
  levelHint: string | undefined,
): void {
  const filledSlots = new Set<number>()
  for (const a of assigned) if (a.slotIdx !== null) filledSlots.add(a.slotIdx)
  slots.forEach((slot, slotIdx) => {
    if (slot.optional) return
    if (filledSlots.has(slotIdx)) return
    out.push(
      withHint(ctx, slotHint(slot, levelHint)).finding({
        id: 'structure/section-missing',
        ...(slot.names[0] === undefined ? {} : { section: slot.names[0] }),
        message: `required section ‘${slot.names.join('’ / ‘')}’ is missing`,
      }),
    )
  })
}

/**
 * Checks order and undeclared sections. `recognized-relative` and `strict` run their order check.
 * Then, on a level that is not `strict` and has `allowUnknown: false`, each undeclared section is
 * reported unless a gap allows it. On such a level every undeclared section counts toward the one
 * gap. `order: "none"` with `allowUnknown: true` allows everything.
 */
function checkOrderAndUnknowns(
  order: 'none' | 'recognized-relative' | 'strict',
  allowUnknown: boolean,
  nodes: SectionNode[],
  specs: readonly Spec[],
  slots: Slot[],
  assigned: Assigned[],
  ctx: Ctx,
  out: Finding[],
): void {
  if (order === 'recognized-relative') {
    checkRecognizedRelative(assigned, slots, ctx, out)
  } else if (order === 'strict') {
    checkStrict(nodes, specs, slots, allowUnknown, ctx, out)
  }

  if (order === 'strict' || allowUnknown) return

  // Undeclared sections are allowed only at a gap. With no gap, each one is reported.
  const hasGap = specs.some((s) => unwrapSpec(s).inner.kind === 'gap')
  if (!hasGap) {
    emitStrayUnknowns(assigned, ctx, out)
  } else {
    checkUnorderedGap(assigned, specs, ctx, out)
  }
}

/** One `structure/section-unknown` per undeclared section, on a level with no gap that forbids them. */
function emitStrayUnknowns(assigned: Assigned[], ctx: Ctx, out: Finding[]): void {
  for (const a of assigned) {
    if (a.slotIdx === null) {
      out.push(
        ctx.finding({
          id: 'structure/section-unknown',
          section: a.node.name,
          message: `unexpected unknown section ‘${a.node.name}’; unknown sections are not permitted here`,
          pos: a.node.pos,
        }),
      )
    }
  }
}

/** Runs the block-kind, anchor and rule checks for each declared section that is present. */
function runPresentSlotChecks(
  assigned: Assigned[],
  slots: Slot[],
  ctx: Ctx,
  out: Finding[],
  levelHint: string | undefined,
): void {
  for (const a of assigned) {
    if (a.slotIdx === null) continue
    const slot = slots[a.slotIdx]!
    if (!slot.opts) continue
    runSectionChecks(a.node, slot.opts, ctx, out, slot.groupDescription ?? levelHint)
  }
}

/**
 * `recognized-relative`: declared sections keep their declared order. Undeclared sections may sit
 * anywhere. In document order, a declared section whose spec index is less than the largest index
 * seen so far is out of place. The members of an `anyOrder` group share one spec index, so they
 * may come in any order among themselves.
 */
function checkRecognizedRelative(
  assigned: Assigned[],
  slots: Slot[],
  ctx: Ctx,
  out: Finding[],
): void {
  let maxSpec = -1
  for (const a of assigned) {
    if (a.slotIdx === null) continue
    const specIdx = slots[a.slotIdx]!.specIdx
    if (specIdx < maxSpec) {
      out.push(
        ctx.finding({
          id: 'structure/section-order',
          section: a.node.name,
          message: `‘${a.node.name}’ appears after a later-declared section; recognized sections must keep declared order`,
          pos: a.node.pos,
        }),
      )
    } else {
      maxSpec = specIdx
    }
  }
}

/**
 * `strict`: declared sections in declared order; undeclared sections go to a `gap()` when one is
 * reachable, and are otherwise reported unless `allowUnknown`. It walks the document sections
 * and the specs together:
 *   - A section that matches the current slot fills it.
 *   - A section that matches a later slot fills that slot. Each required slot it passes on the
 *     way is recorded against it. When a section for one of those slots arrives later, the
 *     early section is out of order and gets `structure/section-order`. A passed slot that
 *     never arrives is only `structure/section-missing`.
 *   - An undeclared section skips optional and filled repeatable slots, and a group once each
 *     required member has a section, and is counted toward a gap it reaches. Where a required slot or the end stops it, it gets
 *     `structure/section-unknown` under `allowUnknown: false`.
 *   - A declared section for a slot that undeclared sections skipped, before any declared
 *     section fills a slot, sends the walk back to where they started. Under
 *     `allowUnknown: true` the gap count they added is taken back. Under `allowUnknown: false`
 *     the walk goes back only when no gap took them, since there they had to be in the gap.
 *   - The members of an `anyOrder` group are slots at one spec index. The group stays current,
 *     as a repeatable slot does, while sections for its members follow, in any order. So an
 *     undeclared section between two members is handled as one between two adjacent slots, and
 *     a member after a section for a later slot is out of order.
 * Then each gap's count is checked against its bounds.
 *
 * `admitPastSequence` handles sections after the last spec. `emitGapCounts` checks the gap
 * bounds.
 */
function checkStrict(
  nodes: SectionNode[],
  specs: readonly Spec[],
  slots: Slot[],
  allowUnknown: boolean,
  ctx: Ctx,
  out: Finding[],
): void {
  // The number of sections each gap has taken in: specIdx → count.
  const gapCount = new Map<number, number>()
  specs.forEach((s, i) => {
    if (unwrapSpec(s).inner.kind === 'gap') gapCount.set(i, 0)
  })

  // How many sections each slot has taken so far. A repeatable slot stays current while
  // matching sections follow, so its count can exceed one.
  const fills = new Map<Slot, number>()

  /** True when the slot stays current after it takes a section: repeatable, or a group member. */
  function staysCurrent(slot: Slot): boolean {
    return slot.repeatable || slot.grouped
  }

  /** Records that `slot` took a section. */
  function fill(slot: Slot): void {
    fills.set(slot, (fills.get(slot) ?? 0) + 1)
  }

  /**
   * True when the slot at `at`, or any member of the `anyOrder` group there, has a section. A
   * filled position acts like an optional slot when a section for a later slot arrives.
   */
  function positionFilled(at: number): boolean {
    return slots.some((s) => s.specIdx === at && (fills.get(s) ?? 0) > 0)
  }

  /** The first slot at or after `fromSpecIdx` that names `name`, or `null`. */
  function matchesSlotFrom(name: string, fromSpecIdx: number): Slot | null {
    return slots.find((s) => s.specIdx >= fromSpecIdx && s.names.includes(name)) ?? null
  }

  /** The slot before `beforeSpecIdx` that names `name`, or `undefined`. */
  function passedSlot(name: string, beforeSpecIdx: number): Slot | undefined {
    return slots.find((s) => s.specIdx < beforeSpecIdx && s.names.includes(name))
  }

  /**
   * True when the walk may pass `slot` without a section for it: the slot is optional, or it is
   * a repeatable slot or a group member whose position already has a section. A repeatable
   * slot's bounds are checked separately (repeat-count), and a missing member is
   * `structure/section-missing`.
   */
  function isSkippable(slot: Slot): boolean {
    return slot.optional || (staysCurrent(slot) && positionFilled(slot.specIdx))
  }

  /**
   * True when an undeclared section may pass `slot`: the slot is optional, or it is a repeatable
   * slot or a group member that has a section of its own. A group with a required member still
   * unfilled holds an undeclared section, as adjacent required slots would.
   */
  function undeclaredMayPass(slot: Slot): boolean {
    return slot.optional || (staysCurrent(slot) && (fills.get(slot) ?? 0) > 0)
  }

  // Set while undeclared sections have moved the walk past declared slots: the specIdx they
  // started from, the gap that took them (if any) and how many it took. The next declared
  // section that fills a slot clears it.
  let detour: { from: number; gap: number | null; taken: number } | null = null

  // Required slots that a section for a later slot jumped over, each mapped to that early
  // section. A section that then arrives for one of these slots shows the early one was out of
  // order.
  const jumpedBy = new Map<Slot, SectionNode>()

  let specIdx = 0
  let docIdx = 0
  while (docIdx < nodes.length) {
    const node = nodes[docIdx]!

    // A declared section whose slot is already behind the walk. It is out of order when its slot
    // was an optional one skipped for a later section, or a filled repeatable slot or group that
    // a later section closed. When its slot is a required one that a later section jumped over,
    // the early section is the one out of order, and it is reported here, once. A second section
    // for a filled non-repeatable slot or group member is `structure/duplicate-section`. Either
    // way it neither moves the walk nor counts toward a gap.
    const passed = passedSlot(node.name, specIdx)
    if (
      passed !== undefined &&
      detour !== null &&
      passed.specIdx >= detour.from &&
      (allowUnknown || detour.gap === null)
    ) {
      // Undeclared sections skipped this slot. They came before it, so go back to where they
      // started and check the section again.
      if (detour.gap !== null) {
        gapCount.set(detour.gap, (gapCount.get(detour.gap) ?? 0) - detour.taken)
      }
      specIdx = detour.from
      detour = null
      continue
    }
    if (passed !== undefined) {
      const filled = positionFilled(passed.specIdx)
      const early = jumpedBy.get(passed)
      if (early !== undefined) {
        out.push(
          ctx.finding({
            id: 'structure/section-order',
            section: early.name,
            message: `‘${early.name}’ appears before required section ‘${passed.names.join('’ / ‘')}’; strict order is violated`,
            pos: early.pos,
          }),
        )
        // One finding per early section, however many of the slots it passed arrive.
        for (const [idx, n] of jumpedBy) if (n === early) jumpedBy.delete(idx)
      } else if (
        (passed.optional && !filled) ||
        (staysCurrent(passed) && filled && !(passed.grouped && (fills.get(passed) ?? 0) > 0))
      ) {
        out.push(
          ctx.finding({
            id: 'structure/section-order',
            section: node.name,
            message: `‘${node.name}’ appears after a later declared section; strict order is violated`,
            pos: node.pos,
          }),
        )
      }
      docIdx++
      continue
    }

    if (specIdx >= specs.length) {
      // Past the last spec: a trailing gap takes extras, else an undeclared section is reported.
      admitPastSequence(node, specs, slots, allowUnknown, gapCount, ctx, out)
      docIdx++
      continue
    }

    const spec = specs[specIdx]!
    const u = unwrapSpec(spec)

    if (u.inner.kind === 'gap') {
      // A section that matches a later slot ends the gap. Check it again against the next spec.
      if (matchesSlotFrom(node.name, specIdx + 1) !== null) {
        specIdx++
        continue
      }
      // Otherwise the gap takes the section.
      gapCount.set(specIdx, (gapCount.get(specIdx) ?? 0) + 1)
      if (detour !== null) {
        detour.gap = specIdx
        detour.taken++
      }
      docIdx++
      continue
    }

    // The current spec is a `section` or `oneOf` slot, or an `anyOrder` group of member slots.
    const matched = slots.find((s) => s.specIdx === specIdx && s.names.includes(node.name))
    if (matched !== undefined) {
      fill(matched)
      detour = null
      // A repeatable slot or a group stays current for the next matching section. Any other
      // slot is done.
      if (!staysCurrent(matched)) specIdx++
      docIdx++
      continue
    }

    // The section does not match the current slot. If it matches a later one, it jumps there,
    // and each required slot it passes is recorded, so a section for it that comes later shows
    // this one was early.
    const later = matchesSlotFrom(node.name, specIdx + 1)
    if (later !== null) {
      for (const s of slots) {
        if (s.specIdx >= specIdx && s.specIdx < later.specIdx && !isSkippable(s)) {
          if (!jumpedBy.has(s)) jumpedBy.set(s, node)
        }
      }
      // This section fills the later slot. As for the current slot, a repeatable one or a group
      // stays current for the next matching section, and any other is done.
      fill(later)
      detour = null
      specIdx = staysCurrent(later) ? later.specIdx : later.specIdx + 1
      docIdx++
      continue
    }

    // The current slot, or every member of the current group, is optional or already filled:
    // skip it and check the section again. Only an undeclared section gets here, so record where
    // its detour started.
    if (slots.every((s) => s.specIdx !== specIdx || undeclaredMayPass(s))) {
      detour ??= { from: specIdx, gap: null, taken: 0 }
      specIdx++
      continue
    }

    // An undeclared section where a required slot is expected, with no gap here.
    if (slotIndexFor(slots, node.name) === null) {
      if (!allowUnknown) {
        out.push(
          ctx.finding({
            id: 'structure/section-unknown',
            section: node.name,
            message: `unexpected section ‘${node.name}’ in the strict prefix; extras are only permitted after a gap`,
            pos: node.pos,
          }),
        )
      }
      docIdx++
      continue
    }

    // Not reached: a declared section matches the current slot, a later one, or (handled at the
    // top of the loop) an earlier one. Move on so the walk always ends.
    specIdx++
  }

  emitGapCounts(gapCount, specs, slots, nodes, ctx, out)
}

/**
 * Handles a section after the last spec. When the last spec is a gap, the gap takes it.
 * Otherwise an undeclared section is reported under `allowUnknown: false`. `checkStrict` handles
 * a declared section before calling this, so only undeclared sections reach it.
 */
function admitPastSequence(
  node: SectionNode,
  specs: readonly Spec[],
  slots: Slot[],
  allowUnknown: boolean,
  gapCount: Map<number, number>,
  ctx: Ctx,
  out: Finding[],
): void {
  const lastWasGap = specs.length > 0 && unwrapSpec(specs[specs.length - 1]!).inner.kind === 'gap'
  const slotIdx = slotIndexFor(slots, node.name)
  if (slotIdx === null && !lastWasGap && !allowUnknown) {
    out.push(
      ctx.finding({
        id: 'structure/section-unknown',
        section: node.name,
        message: `unexpected section ‘${node.name}’ after the declared sequence`,
        pos: node.pos,
      }),
    )
  } else if (slotIdx === null && lastWasGap) {
    gapCount.set(specs.length - 1, (gapCount.get(specs.length - 1) ?? 0) + 1)
  }
}

/** Checks each gap's count against its `min` and `max` (`structure/gap-count`). */
function emitGapCounts(
  gapCount: Map<number, number>,
  specs: readonly Spec[],
  slots: Slot[],
  nodes: SectionNode[],
  ctx: Ctx,
  out: Finding[],
): void {
  for (const [gapSpecIdx, count] of gapCount) {
    const gap = unwrapSpec(specs[gapSpecIdx]!).inner as GapSpec
    const min = gap.min
    const max = gap.max
    if ((min !== undefined && count < min) || (max !== undefined && count > max)) {
      out.push(
        ctx.finding({
          id: 'structure/gap-count',
          message:
            min !== undefined && count < min
              ? `gap admitted ${count} unknown sections; expected at least ${min}`
              : `gap admitted ${count} unknown sections; expected at most ${max}`,
          ...gapAnchorPos(specs, slots, nodes, gapSpecIdx),
        }),
      )
    }
  }
}

/**
 * Counts undeclared sections toward the first gap, on a level that is not `strict` and has
 * `allowUnknown: false`. Order does not matter there, so every undeclared section counts.
 */
function checkUnorderedGap(
  assigned: Assigned[],
  specs: readonly Spec[],
  ctx: Ctx,
  out: Finding[],
): void {
  const gapSpecIdx = specs.findIndex((s) => unwrapSpec(s).inner.kind === 'gap')
  if (gapSpecIdx === -1) return
  const gap = unwrapSpec(specs[gapSpecIdx]!).inner as GapSpec
  const count = assigned.filter((a) => a.slotIdx === null).length
  if ((gap.min !== undefined && count < gap.min) || (gap.max !== undefined && count > gap.max)) {
    out.push(
      ctx.finding({
        id: 'structure/gap-count',
        message:
          gap.min !== undefined && count < gap.min
            ? `gap admitted ${count} unknown sections; expected at least ${gap.min}`
            : `gap admitted ${count} unknown sections; expected at most ${gap.max}`,
      }),
    )
  }
}

/**
 * The pos a gap-count finding carries: the first section for the slot, or any member of the
 * group, declared next after the gap, else omitted.
 */
function gapAnchorPos(
  specs: readonly Spec[],
  slots: Slot[],
  nodes: SectionNode[],
  gapSpecIdx: number,
): { pos?: SectionNode['pos'] } {
  const after = slots.find((s) => s.specIdx > gapSpecIdx)
  if (!after) return {}
  const names = slots.filter((s) => s.specIdx === after.specIdx).flatMap((s) => s.names)
  const node = nodes.find((n) => names.includes(n.name))
  return node ? { pos: node.pos } : {}
}

// ── Per-section checks: block kind, anchors, rules, children ───────────

function runSectionChecks(
  node: SectionNode,
  opts: SectionOpts,
  ctx: Ctx,
  out: Finding[],
  levelHint?: string,
): void {
  // The section's own description, else the level's.
  const sectionHint = opts.description ?? levelHint
  const sctx = withHint(ctx, sectionHint)

  // A declared `^anchor` must be on a block or on the section.
  if (opts.anchor !== undefined) {
    if (!anchorResolves(node, opts.anchor)) {
      out.push(
        sctx.finding({
          id: 'structure/anchor-missing',
          section: node.name,
          message: `section ‘${node.name}’ is missing required block-id ^${opts.anchor}`,
          pos: node.pos,
        }),
      )
    }
  }

  // Block kind, for one leaf or for named leaves bound by `^anchor` or by label. A leaf's own
  // description is the nearest hint for these findings.
  const leaves = bindLeaves(node, opts.content)
  for (const binding of leaves.leaves) {
    kindGate(node, binding, withHint(ctx, leafHintOf(binding.leaf, sectionHint)), out)
  }

  if (opts.extraBlocks === 'error') {
    for (const block of extraBlocks(node, leaves)) {
      out.push(
        sctx.finding({
          id: 'structure/extra-block',
          section: node.name,
          message: `${block.kind} in section ‘${node.name}’ is not declared in its content`,
          pos: block.pos,
        }),
      )
    }
  }

  // Section rules.
  if (opts.rules) {
    for (const r of opts.rules) {
      out.push(...r.run(node, sctx))
    }
  }

  if (opts.children) {
    matchLevel(node.sections, opts.children, ctx, out, sectionHint)
  }
}

/** A leaf's hint: the `description` in its options, else the section's hint. */
export function leafHintOf(leaf: LeafSpec, sectionHint: string | undefined): string | undefined {
  const desc = (leaf.config as { description?: unknown } | undefined)?.description
  return typeof desc === 'string' ? desc : sectionHint
}

/** True when this section or one of its blocks has the anchor `id`. */
function anchorResolves(node: SectionNode, id: string): boolean {
  if (node.anchors.includes(id)) return true
  return node.blocks.some((b) => b.anchor === id)
}

/**
 * Checks that a leaf's block ({@link bindLeaves}) is present and of the right kind.
 *   - No block: `structure/block-missing`. That is no block of a leaf kind, no block with the
 *     record key's anchor, no paragraph with the leaf's label, or no block of a leaf kind after
 *     that paragraph and before another leaf's label paragraph. It is placed on the label
 *     paragraph when there is one, else on the heading.
 *   - A block of the wrong kind: `structure/block-kind`, unless it is a paragraph the leaf's
 *     `orNone` accepts.
 * The block's data (columns, rows, items) is checked by the content plane.
 */
function kindGate(node: SectionNode, binding: LeafBinding, ctx: Ctx, out: Finding[]): void {
  const { key, leaf, block: candidate, labelParagraph } = binding
  const expected: BlockKind = leaf.kind
  if (!candidate) {
    out.push(
      ctx.finding({
        id: 'structure/block-missing',
        section: node.name,
        message: blockMissingMessage(node.name, expected, key, leaf.label, !!labelParagraph),
        pos: labelParagraph ? labelParagraph.pos : node.pos,
      }),
    )
    return
  }
  if (candidate.kind !== expected && !binding.none) {
    out.push(
      ctx.finding({
        id: 'structure/block-kind',
        section: node.name,
        message: `block in section ‘${node.name}’ is a ${candidate.kind}; expected a ${expected}`,
        pos: candidate.pos,
      }),
    )
  }
}

/** The message of a `structure/block-missing` finding, by how the leaf selects its block. */
function blockMissingMessage(
  section: string,
  expected: BlockKind,
  key: string | undefined,
  label: string | undefined,
  labelFound: boolean,
): string {
  if (label !== undefined) {
    return labelFound
      ? `section ‘${section}’ has no ${expected} block after the label ‘${label}’`
      : `section ‘${section}’ is missing the label ‘${label}’ for a ${expected} block`
  }
  return key !== undefined
    ? `section ‘${section}’ is missing a ${expected} block at ^${key}`
    : `section ‘${section}’ is missing a ${expected} block`
}

// ── Entry points ─────────────────────────────────────────────────────────────────

/**
 * Matches the top-level sections against the body grammar and returns every `structure/*`
 * finding, in the order they were made. `validate()` sorts them. `rootHint` is the contract's
 * `description`, the last fallback for hints.
 */
export function matchStructure(
  tree: { root: SectionNode },
  body: SectionSeq,
  ctx: Ctx,
  rootHint?: string,
): Finding[] {
  const out: Finding[] = []
  matchLevel(tree.root.sections, body, ctx, out, rootHint)
  return out
}

/**
 * Reports `structure/heading-depth-jump` (warn) for a heading more than one level below its
 * parent section, such as an H4 right under an H2. `parse()` keeps the deeper heading's true
 * depth under its nearest parent and inserts nothing, so the jump shows as
 * `child.depth > parent.depth + 1`.
 *
 * It scans the whole tree, not the grammar, so it reports a skipped level whether or not the
 * contract declares those sections. The root's direct children are not checked. The root stands
 * for the H1 title and is not a real heading in the source.
 */
export function scanHeadingDepthJumps(root: SectionNode, ctx: Ctx): Finding[] {
  const out: Finding[] = []
  const walk = (parent: SectionNode, isRoot: boolean): void => {
    for (const child of parent.sections) {
      if (!isRoot && child.depth > parent.depth + 1) {
        out.push(
          ctx.finding({
            id: 'structure/heading-depth-jump',
            section: child.name,
            message: `heading ‘${child.name}’ (H${child.depth}) skips a level under ‘${parent.name}’ (H${parent.depth})`,
            pos: child.pos,
          }),
        )
      }
      walk(child, false)
    }
  }
  walk(root, true)
  return out
}
