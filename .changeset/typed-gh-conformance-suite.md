---
'@osdlc/typed-gh': patch
---

The package and the Rust `typed-gh` crate now run one conformance suite,
`packages/conformance/typed-gh/suite.json`, of which this package is the
reference: the command lines of `api` and `graphql`, the reading of their
answers and of paged output, `classifyGhFailure`, the `PullRequest` that
`prView` reads, and the branch rule of `parsePrRef`. The README's "The Rust
twin" section says where to find it. No behaviour changed.
