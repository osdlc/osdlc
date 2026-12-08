---
title: markdown-contract splits into a body contract and a document contract
status: decided
decided: "2026-12-05"
---

markdown-contract splits into a body contract and a document contract. markdown-contract is
specified as two parts, so that other specs can use the body part alone.

| Spec | Says | Used by |
| --- | --- | --- |
| Body contract | What a Markdown body must hold: the grammar over heading sections, the content of tables, lists and code blocks, text rules, and the findings a check gives. | The two below. |
| Document contract | A schema for the frontmatter, a body contract, and the config that sends each file of a folder to a contract. | The `markdown-contract` command, on any folder. |
| corpus-schema type | A JSON Schema for a record's data, and a body contract for its body. | Corpora. |

A corpus-schema type is a sibling of a document contract. It does not use one.

## Why

- **The two parts are already apart.** A YAML contract has `frontmatter`, `body` and
  `description`, and the body grammar never reads the frontmatter. A contract with only a `body`
  loads today.
- **There are two frontmatter checkers, and they disagree.** markdown-contract compiles a subset
  of JSON Schema to Zod, with no `oneOf`, `$ref` or `patternProperties`. corpus-schema uses the
  whole of JSON Schema 2020-12. A corpus type cannot hand its schema to markdown-contract. With the
  split it does not need to: the type's schema checks the data, and the body contract checks the
  body.
- **corpus-schema invents no body format** ([D13](D13%20The%20model%20layer%20sits%20above%20store%20specs.md)).
  It points at the body contract.

## What changes

- [Task 56](../tasks/56%20Contract%20spec.md) writes two specs, each with its own conformance
  cases. The fixtures in `packages/ts/markdown-contract/corpus/` are the start.
- The package and the crate stay one each. The split is in the specs and the cases.
- A rule written in code can read the frontmatter and the body together. It stays in the document
  contract. A corpus is pure data, so a corpus type takes a body contract written as data only.
- [Task 57](../tasks/57%20Body%20contract.md) gives a corpus type its body contract. With
  [D20](D20%20Type%20definitions%20live%20in%20a%20_schema%20folder.md) the contract can be a file
  in the type's folder under `_schema/`, where it is not mistaken for a record.

## A type's body contract

- **It is a file of its own** in the type's folder under `_schema/`, beside the schema file. Writing
  it inside the schema may come later.
- **Its name is `<type>.body.yaml`**, such as `_schema/tasks/tasks.body.yaml`. The name has no
  `.schema.` in it, so nobody takes it for the type's schema.
- **The name alone binds it to the type.** The schema has no keyword for it. An `x-body` keyword,
  which names a contract file or holds the contract, may come later.
- **A record passes the body contract of every type up its chain, each checked alone.** Nothing is
  merged. So a contract meant to be extended should allow extra sections. This is the first rule
  to try, and real corpora will show whether it is enough.

- **Body contracts are level 3.** A corpus that uses one states `level: 3` in its root file, as
  `extends` and `uses` need a stated `level: 2`. Level 3 permits body contracts. It does not ask
  every type to have one, since many types have free bodies. A validator says which level it
  checks up to. When it meets a corpus above that level, it says that it has not checked it, and
  does not pass it.

## Not decided here

- Whether body contracts apply to narrative as well as records.
- Whether a body that passes is read back as data, such as the rows of a table.
- Whether a document contract's frontmatter takes the whole of JSON Schema. That is
  [task 105](../tasks/105%20Contract%20frontmatter.md).
- Whether level 3 also holds other rules, such as the rest of the file contracts
  ([task 103](../tasks/103%20File%20contracts.md)).
