---
"@osdlc/workstation-cleaner": minor
---

The main entry exports the types its public signatures use: `ResultSummary` and the types inside it (`ResultOutcome`, `ResultSection`, `ResultCard`, `ResultRow`, `Tally`), `Tilde`, `GrantedFor`, `MountOptions` and `DescriptorSettings`, so a caller can name what `summarize`, `outcomeOf`, `CleanOptions`, `ToolchainsOptions` and `descriptorPlugin` take and return. The TSDoc of `RunOutcome`, `DropReason`, `DeleteOutcome` and `Level` says that more values may be added in a minor release. Tests pin the exports of the main entry and `./testing`, values and types, as one already pins `./plugin`'s. No export is removed.
