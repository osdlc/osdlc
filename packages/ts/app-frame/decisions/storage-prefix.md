# The storage keys have a neutral default prefix

## Decision

Every `localStorage` key the frame writes starts with a prefix. The default is `frame`. A host sets `appConfig.shell.storagePrefix` to change it. The `storage-prefix` plugin passes the value to `setStoragePrefix` before any other plugin reads a key.

## Why

The keys used to carry the name of one product. A public layer cannot carry that. An app that already saved layouts under a prefix sets the same prefix and loses nothing.

## Consequences

- An app that did not set a prefix before gets the keys `frame.panes.*`, `frame.panel-locations` and `frame.shell.strip.*`.
- `PANEL_LOCATION_STORE_KEY` became the function `panelLocationStoreKey()`, since the key depends on the prefix.
