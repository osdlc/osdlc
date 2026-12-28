---
'@osdlc/pack-schema': patch
---

The emitted JSON Schema and corpus-schema profile read a rule as the validator does when a property it names has a default.

- A rule's `where` on a property with a default now holds for a value that leaves the property out, when the default is one of the values it asks for. The schema took the property to be absent, so it accepted values the validator rejects, and for `allowedWhen` rejected values it accepts.
- A `requiredWhen` on a property with a default is not in the schema, since the default fills it. The schema rejected a value that left the property out.
- `compile` reports a default that fails a `contains` rule on its property, the pack's own or an inherited one. The pack compiled, and the validator then rejected every value that left the property out. Give a default that the rule accepts, or none.

Run `pack-schema build` again on a pack with such a rule, and `pack-schema corpus` on every pack with a profile, since the profile's README says how a rule reads a default. `check` reports each as out of date until then.
