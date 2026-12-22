# Fixtures

`frames.json` holds the golden frame vectors of the `terminal-host` crate, copied from version
0.3.3 (`tests/fixtures/frames.json` in that crate). `hex` is the canonical encoding and `frame`
describes it. `tests/frame.test.ts` decodes and re-encodes every vector.

When the crate changes its wire format, copy its new `frames.json` here and update the version above.
