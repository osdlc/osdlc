# The source and the transport are injected

## Decision

The package knows no host. A `NodeSource` that the caller supplies lists the children of an address. The caller also supplies the transport, which is handed to the source.

## Why

The model needs three facts and no more: addresses are opaque, a container may have children, and a page may be cut short. What a node is and how to fetch it differ for each host. A file tree, a note vault and a remote listing all fit.

Because addresses are opaque, the model never splits or joins them. It puts a page of children under the address it listed. The only functions that split a path are `entriesFromPaths` and `parentOfPath`, and a caller opts in by calling them.

## Consequences

- A host that wants a default transport wraps `useNodeTree` and supplies it.
- A host maps its own node types onto `container` and `leaf`.
