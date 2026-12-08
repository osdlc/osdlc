---
title: Sections in any order
description: Declare a group of sections that fill one position in any order, each at most once, in code and in YAML.
---

`anyOrder(members, { description })` declares a group of sections that fill
one position of a level. The members may come in any order among themselves,
and each may appear at most once.

```ts
sections({ order: 'strict', allowUnknown: false }, [
  section('Summary'),
  anyOrder(['Risks', optional(section('Costs'))], {
    description: 'Risks and costs, in either order.',
  }),
  section('Decision'),
])
```

## Members

A member is one of:

- a heading name, the same as `section(name)`: required;
- a `section(...)`, with its own `content`, `children`, `rules`, `anchor`,
  `description` and alias spellings: required;
- an `optional(section(...))`: it may be absent.

`AnyOrderMember` admits only these, so a `oneOf`, `gap` or nested `anyOrder`
as a member, optional or not, is a type error. Built without the types, such
a member, a repeatable member and an empty group throw `ContractBuildError`
with the id `contract/any-order-member` when the grammar is built. Each member is keyed at
its level, so two members, or a member and a section of the level, whose names
have the same camelCase key throw `contract/key-collision`.

`optional(anyOrder(...))` makes every member optional.

## What a document gets

| Document | Finding |
| --- | --- |
| A member appears a second time | `structure/duplicate-section` on the repeat |
| A required member is absent | `structure/section-missing`, with the member's first name in `section` |
| A member outside the group's position, under `strict` or `recognized-relative` | `structure/section-order` |
| An undeclared section between two members, under `strict` with `allowUnknown: false` | `structure/section-unknown` |

The group's `description` is the hint of a finding about a member that has
no `description` of its own, the way a level's description is. A finding
about the level, such as `structure/duplicate-section`, keeps the level's
hint.

## Order

- `none`: the group adds nothing to the order check. Each member is a
  section of the level.
- `recognized-relative`: the group keeps its declared place among the other
  declared sections. Undeclared sections may sit anywhere, between members
  too.
- `strict`: the group is one position in the sequence. It takes sections for
  its members, in any order, until a section that is not a member arrives,
  the way a repeatable section takes its repeats. A member after a section
  declared later than the group is out of order. The members are adjacent
  slots, so an undeclared section between two members is handled as it is
  between two adjacent sections: with `allowUnknown: false` and no `gap()`
  there, it is `structure/section-unknown`. With `allowUnknown: true` it is
  allowed. A `gap()` after the group takes undeclared sections only once
  each required member has a section. With `allowUnknown: false`, an undeclared section
  that comes while a required member has no section stays at the group, as
  it would before a required section declared ahead of the gap, so it is
  `structure/section-unknown` and the gap does not count it.

## Typed model

Each member reads back as its own section, exactly as if it were declared as
a plain slot of the level. A member declared as a heading name or as a
`section(...)` is a key of the typed body: `doc.body.Risks` is a
`SectionView`, and a member whose only content is a table leaf reads back as
its `TableView`. An `optional(section(...))` member, as at the level, adds no
typed key; read it with `doc.body.section(name)`.

## YAML

The group is a body node with the selector `anyOrder`, holding a list of
`section` nodes and nothing else. A member's `minContains: 0` makes it
optional. `maxContains` may only be 1, and `minContains` only 0 or 1. The
node takes a `description` beside `anyOrder`.

```yaml
body:
  order: strict
  additionalSections: false
  sections:
    - section: Summary
    - anyOrder:
        - section: Risks
          content:
            list: {}
        - section: Costs
          minContains: 0
      description: Risks and costs, in either order.
    - section: Decision
```
