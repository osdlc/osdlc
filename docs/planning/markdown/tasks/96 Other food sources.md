---
number: 96
title: Other food sources
detail: OFF, CNF, CoFID, FNDDS
status: deferred
type: functional
milestone: "[m-model-layer](../milestones/m-model-layer.md)"
after:
  - "[95 Food corpus consumers](95%20Food%20corpus%20consumers.md)"
---

Each is its own optional pull request:

- an `open-food-facts` slice builder and ODbL package (other corpora refer to OFF by id only, never copy it);
- the Canadian Nutrient File;
- CoFID;
- Foundation 2026-10 as a release bump;
- the FNDDS tag set.

The `infoods_tagname` field is the join key for the national tables. AFCD and Frida wait for their licences to be confirmed. Deferred until an app asks.

Part of [89 Food corpus](89%20Food%20corpus.md). See the food corpus plan, `docs/planning/food-corpus.md`.
