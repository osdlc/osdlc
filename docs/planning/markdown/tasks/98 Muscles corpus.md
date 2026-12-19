---
number: 98
title: Muscles corpus
detail: muscles, groups, regions
status: todo
type: functional
milestone: "[m-model-layer](../milestones/m-model-layer.md)"
---

Create `packages/corpora/muscles`: 254 muscles, the muscle groups and the body regions from the fitness vault, with FMA, Uberon and wger ids.

Done when all of these are true:

- `validate --strict` passes.
- Every muscle has a group and a region.
- The vault's six movement groups are gone from it.
- The plan's section 1 acceptance checks pass. Do not publish before the owner settles the licence of the imported muscle text.

Part of [97 Fitness corpora](97%20Fitness%20corpora.md). See the fitness corpora plan, `docs/planning/fitness-corpora.md`.
