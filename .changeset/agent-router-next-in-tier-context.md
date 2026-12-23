---
"@osdlc/agent-router": patch
---

Fixed:

- Under the author rule, the next model of the tier (step 3) reads the entry's `[ctx=max]` as its own largest context. It had to reach the first model's size, so a different model with a smaller window was passed over for the author's own. When the first model's size was unknown, the request was dropped without a warning. The trace now also says when that next model's effort moved or could not be checked, or its context could not be checked, and a next model that cannot take the entry's effort or context is in `skipped` and the trace. It was passed over without a word.
- The author rule no longer takes a dated release and its undated base (`claude-opus-5-5-20261014` or `gpt-4o-2024-08-06`, and the id without the date) for two different models, whether the catalogue holds both, one or neither. An author model with a context suffix, such as `opus[1m]`, is the model without it. An author model of `null` counts as unknown.
- `modelsDevRows` keeps a dated model (`x-20261001`) as a row of its own when its undated base is listed but refused as malformed. Such a model was in neither `models` nor `rejected`.
- `layerCatalogue` copies a `serves` entry that has a `via`, as it copies every other field. The merged catalogue shared the layer's object.

Corrections to the README, the guide and TSDoc: the examples pin `claude/claude-opus-5-5`, which the shipped catalogue knows, in place of `claude/opus-5.5`, which it does not; the README's order for `native_name` is the code's; the guide says where `problems` are and that a row with a dangling reference stays; and the trace is no longer described as exactly one line per entry.
