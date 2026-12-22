# The prefix is `Ds`, and `--ds-*` for tokens

## Decision

- Components are `DsButton`, composables are `useDsTheme`, utilities are `dsSemantics`, constants are `DS_SCHEMA_FORM`, tokens are `--ds-*` and attributes are `data-ds-*`.
- The old `D` names work for one release, marked deprecated. They are components registered a second time, generated aliases, and `--d-*` tokens that alias `--ds-*`.
- `scripts/migrate-ds.mjs` renames the old names in a consumer's code.

## Why

`@osdlc/panes-vue` and `@osdlc/terminal-vue` name their tokens after the package noun (`--pane-*`, `--terminal-*`). A bare `--ui-*` or `U*` prefix would follow that rule but cannot be used here: Nuxt UI owns `--ui-*` and the `U` components, and this layer reads `--ui-radius`, `--ui-text` and `--ui-bg` in many places. `Ds` stands for design system, is short, and is free. The alternative `--osdlc-*` is clearer but six characters longer on about 3,000 uses.

The composable names do not use a bare `useTheme` or `useToast`, since Nuxt UI exports `useToast`.

## Consequences

- A rule that sets an old token, such as `--d-bg-base: red`, does not move the new token. The alias covers reading only.
- The compat files are generated and a test fails when they are stale. The next release deletes them with the `components:extend` hook.
