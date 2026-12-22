# Theme through `--ds-*` variables with fallbacks

## Decision

The components read `--ds-*` CSS variables. Each read has a built-in fallback. The package has no tokens file.

## Why

`@osdlc/ui` names its design tokens with the `--ds-` prefix. A host that uses it themes the tree with no mapping. A host with other tokens sets the variables itself. The fallbacks let the pane render outside a themed shell.

The package could own a `--node-tree-*` contract with a tokens file, as `@osdlc/panes-vue` does. That adds a file and a mapping step for no current user. Revisit it if a user outside `@osdlc/ui` needs it.

The source read `--d-*` before the first release. Hosts that set the old names rename them. The README lists the 18 variables, and a test checks the list against the components.
