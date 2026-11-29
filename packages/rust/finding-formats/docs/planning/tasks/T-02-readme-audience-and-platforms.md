---
id: T-02
type: task
state: open
created: 2026-11-28
---

# T-02: README: audience, when not to use, and platforms

## Goal

A reader can tell whether the crate fits and where it runs.

## Today

`README.md` opens with what the crate does but not who it is for or when not to use it, and says
nothing of platforms. CI tests on Linux, macOS and Windows; `wasm32-unknown-unknown` is built by the
workspace's wasm job.

## Approach

Add the audience, a when-not-to-use paragraph, and a Platforms section (every platform std supports,
plus `wasm32-unknown-unknown`).

## Acceptance criteria

- [ ] The README has them.
