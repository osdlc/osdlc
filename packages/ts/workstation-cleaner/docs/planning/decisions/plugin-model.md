---
type: decision
state: accepted
created: 2026-11-19
---

# Cleanup is a flat set of plugins under one core

## Question

A machine's leftovers come from many tools: git, cargo, Node, editors, Orca,
Docker, Ollama and more. Each tool knows its own data, and some know when
another tool's data is still in use (an editor has a worktree open). How
does one command clean all of them without one tool's rules overriding
another's?

## Options

- **One tool with adapters that re-rank its rows.** The git sweep stays the
  core, and each tool adds rows or changes a row's verdict in a chain. A
  later adapter can undo an earlier one's verdict, and the order of the
  chain decides the outcome.
- **A flat set of plugins, each proposing and objecting, under one core.**
  Chosen.

## Decision

Every tool is a plugin, `git` among them. The core calls the plugins in
fixed phases:

detect, scope, discover, roots, object, decide, re-check, prepare, delete,
deleted.

- A plugin says whether it applies to this machine (detect), adds places to
  look in (scope), proposes **candidates** it owns
  (discover), and **objects** to any candidate, its own or another's
  (object). It does not see other plugins' objections.
- Objections only add up. `refuse` blocks a candidate, `protest` lets it run
  only when a person allows the code by name (`--allow <code>`), and `note`
  informs without gating.
- The core decides what runs, then discovers and objects again just before
  it deletes (re-check). A candidate that changed, vanished or is now
  refused does not run.
- Each candidate's owner deletes it. Before that every plugin may `prepare`;
  after it every other plugin hears what went (`deleted`).
- One flat plan and one receipt cover every plugin.
- Plugin order is fixed and stated. It decides only which plugin keeps a
  duplicate candidate, with a warning naming both.
- A failed `prepare` stops only that candidate. A `FatalRun` stops the run.
- A candidate lists the candidates that must go first (`requires`). If one of
  those does not run, the candidate does not either.
- The `git` plugin is
  [`@osdlc/repo-cleaner`](https://github.com/osdlc/osdlc/blob/main/packages/ts/repo-cleaner/README.md),
  used as a library. It keeps its own command line and its safety rules.

## Why

- A plugin can stop a delete, but cannot change how another plugin judges
  its own candidate. So no plugin's safety rule can be undone by a later
  one, and the order of the plugins does not change what is safe.
- The re-check means a plan saved earlier is never trusted as it is: what
  runs is what is still true at delete time.
- One plan and one receipt give one place to review before, and to check
  after.
- Anyone can add a plugin for their own tool, from
  `@osdlc/workstation-cleaner/plugin`, under the same rules as the shipped
  ones.

## Reopen if

A plugin needs to take over another plugin's delete, or to change how
another plugin's candidate is judged rather than object to it.
