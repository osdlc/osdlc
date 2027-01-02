# The osdlc config, version 1

**Status: proposed, version 1.** It is in force once the pull request that adds it merges.
It lives here, beside its [conformance cases](README.md). The reference reader is the
[`@osdlc/config`](../../ts/config/README.md) package.

The osdlc config is the one place a person, a tool or an agent looks to learn
what a project is and how work is done in it. This document states its files.
A reader that follows it passes the cases in [`suite.json`](suite.json).

Three things stay out of the config: explanations, which belong in the README
and the docs; secrets, where a file may name only the environment variable;
and work in progress, such as the open milestone or the current branch.

## Files

A file can be shared in only one way, so there is one file for each way.

| File        | Path                   | Shared with                                  | Answers                                                    |
| ----------- | ---------------------- | -------------------------------------------- | ---------------------------------------------------------- |
| Project     | `osdlc/project.yaml`   | Everyone who clones the repository           | What is this project, and how is work done in it?          |
| Portfolio   | `osdlc/portfolio.yaml` | Everyone who manages the set of repositories | Which repositories belong together?                        |
| Workstation | `~/.config/osdlc/`     | Nobody. It is one machine                    | Where are the checkouts, and what is this person's set-up? |

The workstation files are not stated here. `repositories.yaml` belongs to
`@osdlc/ecosystem`, and the
[machine-files standard](../../../standards/machine-files.md) has the rules
for the folder.

Rules between the files:

- Names cross between files, and paths on a disk do not. A repository is
  written `host/owner/name`. Only the workstation turns a name into a folder.
- The project file holds nothing about a machine. The test: would the value be
  the same on a teammate's computer?
- A project describes only itself. It names no other project.
- Nothing repeats what can be found in the repository, such as its languages,
  packages, tasks and the dependencies between packages.

## Layout

```text
<project root>/
  osdlc/
    project.yaml        the project file
    portfolio.yaml      only in a repository that manages others
    project.scan.yaml   a scan of what exists, committed
    corpus/             the project's written records
    .local/             one person's files, not committed
      project.yaml      that person's settings for this project
    .cache/             can be made again, not committed, safe to delete whole
```

The project root is the folder that holds `osdlc/`. The project a folder
belongs to is the nearest folder, from it upward, that holds
`osdlc/project.yaml`. A project inside another project is its own project.

Version 1 fixes the place of `project.scan.yaml` and not its contents. It is
written by a scan and never edited by hand, so the project file holds only
what a person decided.

## Common rules

### Reading a file

- A file is YAML, read by the rules of
  [`config-layers`](../config-layers/README.md): only `true` and `false` are
  booleans, a duplicate key is an error, and `<<` is an ordinary key.
- Text that is not YAML is the problem `yaml`.
- An empty file, one of comments only, and one whose whole document is null
  (`~` or `null`) are each an empty mapping: YAML reads all three as the same
  value. Any other document that is not a mapping is `not_mapping`.
- Every top-level key is optional. An empty file is a valid project, and a
  valid portfolio with no members.

### Version

`version` is the version of this spec the file follows. A file with none is
version 1. A value that is not a whole number of at least 1, or that is newer
than the reader, is `unsupported_version`: a reader does not guess at a format
it does not know.

Adding a key with a default needs no new version. Renaming or removing a key,
or changing what a value means, does.

### Names

A name is lowercase words joined by `-`, starting with a letter:
`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. A slug, a link, a workflow, a profile and a
job are each a name. Any other spelling is `invalid_name`.

A record kind is spelled as its pack spells it, with `_`:
`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`.

### Text

Text is one line. It is not empty, holds no line break, and has no whitespace
at either end. A reader does not trim: text with a space at an end is
`invalid`.

- Whitespace is the characters with the Unicode `White_Space` property. A
  no-break space (U+00A0) is one. A byte order mark (U+FEFF) is not.
- A line break is U+000A to U+000D, U+0085, U+2028 or U+2029.

As a regular expression in Unicode mode, by ECMAScript's rules:

```text
^\P{White_Space}([^\n\u000B\f\r\u0085\u2028\u2029]*\P{White_Space})?$
```

These are text: `description`, a value under `data.corpus.elsewhere`, a task
name, an agent reference in a profile, and a tool's name, `skill` and
`command`.

A step's command is the one exception. It may span lines and end in a line
break, as a YAML block (`- |`) does, and is returned as written, spaces at
its ends included. It must hold a character that is not whitespace.

An address is `http://` or `https://` followed by one or more characters, none
of them whitespace, and it must parse as a URL by the WHATWG URL Standard.
`http://[` does not. An address that fails is one `invalid` problem, however
many things are wrong with it.

### Paths

Every path in a file starts at a root and stays inside it: the project root in
the project file, and the member repository's root for `exclude` in a
portfolio. It does not start at the config file. A path is refused, as `invalid_path`, when it is
empty, starts with `/` or `~`, names a drive (`C:`), holds a `..` segment, a
backslash or a NUL character. A name that only contains dots, such as
`a..b` or `..hidden`, is fine. Commands run with the project root as their
working folder.

### Repositories

A repository is written `host/owner/name`: a host that is a domain name in
lowercase, then two or more segments. A segment is letters, digits, `.`, `_`
and `-`, and is not `.` or `..`. It has no scheme, no port, no `.git` ending
and no trailing slash:

```text
^(?!.*\.git$)[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+(/(?!\.{1,2}(/|$))[A-Za-z0-9._-]+){2,}$
```

`github.com/osdlc/osdlc`, `github.com/osdlc/.github` and
`gitlab.com/group/sub/name` are repositories. Anything else is `invalid_repo`.

### Unknown keys

- A top-level key that starts with `x-` is never read and never reported. Use
  it for notes and for values reused in the file.
- A key the spec does not define inside a section is `unknown_key`.
- Any other top-level key of the project file may belong to a tool that keeps
  its section there (see [Tools and their own settings](#tools-and-their-own-settings)).
  A reader reports it and carries on. A host that knows every section of the
  file may refuse it, as `unknown_key`.
- The portfolio file has no tool sections, so any other top-level key in it is
  `unknown_key`.

### A value with more than one form

Some values may be written in more than one form: a step is a command or a
`run` mapping, and a tool is a name, a list or a mapping. A reader checks the
value against the form of its own type: text against the text form, a list
against the list form, a mapping against the mapping form. The problems it
reports are that form's. A value of a type no form takes is `invalid`.

### Problems

A reader reports every fault it finds, each with a kind, a path and a sentence
for a person. The kinds and paths are fixed, so every reader names the same
fault the same way. The message is not fixed.

A path is the keys from the top of the file joined by `.`, with an entry of a
list as its index from 0: `workflows.setup.1.run`, `members.0.repo`. A fault
in a key's name is at that key. A fault of the document as a whole is at
`(root)`.

| Kind                  | Fault                                                                 |
| --------------------- | --------------------------------------------------------------------- |
| `yaml`                | The text is not YAML                                                  |
| `not_mapping`         | The document is not a mapping                                         |
| `unreadable`          | The file cannot be read                                               |
| `unsupported_version` | `version` is not a whole number of at least 1, or is newer than the reader |
| `unknown_key`         | A key the spec does not define                                        |
| `invalid`             | A value of the wrong type or shape                                    |
| `invalid_name`        | A name that is not lowercase words joined by `-`                      |
| `invalid_path`        | A path that does not stay inside the project                          |
| `invalid_repo`        | A repository that is not written `host/owner/name`                    |
| `unknown_workflow`    | A step runs a workflow the file does not define                       |
| `workflow_cycle`      | Workflows run each other in a loop                                    |
| `duplicate_member`    | A portfolio lists the same member twice                               |
| `portfolio_cycle`     | Portfolios list each other in a loop                                  |
| `portfolio_not_found` | A portfolio names another that cannot be found                        |
| `local_not_allowed`   | The personal file sets a key that only the project file may set       |

The checks run in groups, and a later group runs only when the earlier ones
found nothing:

1. The document: `yaml`, `not_mapping`.
2. The contents, reported in this order: `version`; then each section in the
   order of this document (`slug`, `description`, `links`, `data`,
   `workflows`, `profiles`, `tools`, then a host's own sections); then, for a
   host that refuses them, the unknown top-level keys in file order. The
   order of the problems inside one section is not fixed.
3. The checks between entries: every `unknown_workflow`, and only when there
   is none, the first `workflow_cycle`; every `duplicate_member`, each at the
   later entry.

## The project file

The file has five areas. A key is in version 1 only when a person decided its
value, nothing can find it in the repository, and something reads it.

```yaml
version: 1
slug: dev
links:
  docs: https://docs.example/dev
data:
  corpus:
    path: osdlc/corpus
    elsewhere:
      work_item: github
workflows:
  setup:
    - bun install --frozen-lockfile
    - run: build-cli
  build-cli:
    - bash scripts/build.sh
  check:
    task: root:check
profiles:
  default: [claude/standard]
  verify: [claude/sonnet]
tools:
  code-graph:
    use: dossier
    skill: dossier
    docs: https://docs.example/dossier
  code-search: [dossier, ripgrep]
  code-host: github
```

### 1. Identity

| Key            | Value                                                              | When unset                       |
| -------------- | ------------------------------------------------------------------ | -------------------------------- |
| `version`      | The version of this spec the file follows                          | 1                                |
| `slug`         | A name                                                             | From the root folder's name      |
| `description`  | One line of text. Written only for a project with no package manifest | None                          |
| `links.<name>` | An `http` or `https` address                                       | None                             |

When the file sets no `slug`, it is the name of the project root's folder in
lowercase, with each run of characters other than `a` to `z` and `0` to `9`
turned into one `-`, and the ends trimmed. When that is not a name, such as
for a folder named `42`, the project has no slug.

### 2. Data

`data` is what the project keeps. Version 1 has one entry, `corpus`: the
project's written records, such as its plans, decisions, standards and tasks.

| Key                            | Value                                   | When unset     |
| ------------------------------ | --------------------------------------- | -------------- |
| `data.corpus.path`             | A path: the folder that holds the records as files | `osdlc/corpus` |
| `data.corpus.elsewhere.<kind>` | Text: the system that holds that kind   | None           |

The folder is a [corpus](../../../docs/terms/corpus.md): its own root file,
`<name>.corpus-schema.md`, says which kinds of record it holds
([corpus-schema](../corpus-schema/SPEC.md)), and the kinds come from a pack
such as `@osdlc/pack-sdlc`. The project file does not list the kinds again.
It names a kind, as its pack spells it, only when that kind is kept somewhere
other than files: `work_item: github` says work items are GitHub issues.

### 3. Workflows

A workflow is a named list of things to run. Five names are roles, which a
tool or an agent runs without knowing the project: `setup`, `check`, `test`,
`build` and `deploy`. Any other name is the project's own.

A workflow is written in one of two forms:

- **A list of steps.** A step is a command, as text, or `run: <name>`, which
  runs another workflow of the file at that point. An empty list is a workflow
  that runs nothing.
- **`task: <name>`.** The workflow is a task in the project's task runner,
  named as the runner spells it, so the command is written once.

A `run` step that names a workflow the file does not have is
`unknown_workflow`, at the step's `run` key. Workflows that run each other in
a loop, a workflow that runs itself included, are `workflow_cycle`. A reader
looks for a loop depth first, from each workflow in file order and through
`run` steps in step order. It reports the first loop it finds, at the workflow
of that loop it reached first.

What a workflow runs is its plan: its commands in order, with each `run` step
replaced by the plan of the workflow it names, and a `task` workflow as one
task step.

### 4. Profiles

A profile is a named agent set-up: a list of one or more agent references,
such as `claude/sonnet`, tried in order. Workflows and tools refer to a
profile by its name. The spec does not define the reference; the tool that
starts the agent does.

### 5. Tools

`tools` says which tool does each job. The spec publishes the standard job
names, so a skill written for a job works in any project. A project may add a
job of its own, under any name.

| Job               | What the tool does                     | How the tool is known   |
| ----------------- | -------------------------------------- | ----------------------- |
| `package-manager` | Installs dependencies                  | Found in the repository |
| `task-runner`     | Runs the project's tasks               | Found in the repository |
| `tool-manager`    | Installs pinned tool versions          | Found in the repository |
| `hook-manager`    | Wires git hooks                        | Found in the repository |
| `code-graph`      | Answers who imports or calls what      | Chosen by the team      |
| `code-search`     | Finds text and symbols                 | Chosen by the team      |
| `code-review`     | Reviews a pull request                 | Chosen by the team      |
| `checks`          | Runs checks and gates                  | Chosen by the team      |
| `pr-update`       | Keeps a pull request current           | Chosen by the team      |
| `code-host`       | Hosts the repository and pull requests | Chosen by the team      |
| `tracker`         | Holds work items                       | Chosen by the team      |
| `agent`           | The coding agent                       | Chosen by the team      |

A job found in the repository is declared only when two tools are found and
one must be chosen.

An entry is written in one of three forms, and reads back as one shape: the
tools in order of preference, and `docs`, `skill` and `command`, each of which
may be absent.

- A tool's name: `code-host: github`.
- A list of names in order of preference: `code-search: [dossier, ripgrep]`.
- A mapping:

| Key       | Value                                           |
| --------- | ----------------------------------------------- |
| `use`     | The tool, or a list in order of preference. Required in a mapping |
| `docs`    | An `http` or `https` address of its documentation |
| `skill`   | The skill that teaches an agent to use it       |
| `command` | How to start it, when that is not its name      |

Tools have different commands and APIs, so an entry is used in one of two
ways. An agent or a skill reads it to know which tool to reach for, and
`skill` and `docs` say how. A program uses it only where a package has an
adapter for that tool behind one interface, as `@osdlc/code-host` has for code
hosts. For a job with no adapter, the entry is guidance for agents and nothing
else.

### Tools and their own settings

The project file says which tool does a job. The tool's settings belong to the
tool: it owns their keys and their schema, and this spec does not define them.
So the project file has no section for gates, merge rules, review rules or
the limits of an unattended run. Each is stated once, by the tool that
enforces it.

A tool may keep its section as a top-level key of the project file. The tool
defines the section and the host that runs the tool passes it to the reader,
which then checks it beside the spec's own sections.

### The personal file

`osdlc/.local/project.yaml` is one person's settings for one project. It is
not committed. A reader merges it over the project file before it checks the
result: where both hold a mapping the two merge key by key, and any other
value in the personal file replaces the project's. A list is replaced whole,
under every key.

The personal file may set `workflows`, `profiles`, `tools` and `x-` keys. It
cannot change what the project is: `slug`, `description`, `links` or `data` in
it is `local_not_allowed`. A tool says whether its own section may be set
there, and a section that may not is `local_not_allowed` too. A key that no
section the reader knows owns is treated as it is in the project file:
reported, or refused by a host that refuses unknown keys.

It carries its own `version`, checked like the project file's. The project's
version is the project file's. A reader reports the personal file's own
problems (`version`, `local_not_allowed`) first, and checks the merged result
only when there are none.

A key is a key whatever its name. A reader that builds mappings in a language
where a name such as `__proto__` is special must treat it as an ordinary key,
in both files and in the merge.

## The portfolio file

A portfolio is a set of repositories managed together.

```yaml
version: 1
slug: osdlc-all
members:
  - repo: github.com/osdlc/osdlc
  - repo: github.com/sksizer/dev
    exclude: [tests/fixtures]
  - portfolio: github.com/osdlc/foundation
```

| Key                   | Value                                                          |
| --------------------- | -------------------------------------------------------------- |
| `version`             | The version of this spec the file follows                      |
| `slug`                | A name                                                         |
| `members[].repo`      | A repository                                                   |
| `members[].exclude`   | Paths, from that repository's root, of folders to leave out    |
| `members[].portfolio` | The repository that holds another portfolio file               |

- A member has `repo` or `portfolio`, not both. Listing the same repository
  twice, or the same portfolio twice, is `duplicate_member`.
- A `portfolio` member adds the members of that portfolio. It does not add the
  repository that holds it.
- The repositories of a portfolio are its own and those of the portfolios it
  lists, and of theirs, depth first in file order. A repository reached more
  than once is listed once, as first reached.
- Portfolios that list each other in a loop, a portfolio that lists itself
  included, are `portfolio_cycle`. Two portfolios that list the same third are
  not a loop.
- A portfolio that names another that cannot be found is
  `portfolio_not_found`.
- A repository can be in several portfolios.

In version 1 a portfolio sets no policy for its members. It only lists them.

## Modes

Every section is in one of three modes. All of version 1's sections are
canonical; the other two are named here so that later sections use the same
words.

| Mode                  | Meaning                                                              | Edited by                      |
| --------------------- | -------------------------------------------------------------------- | ------------------------------ |
| Canonical             | Decided here                                                         | A person                       |
| Canonical and emitted | Decided here, and written out to another tool's file by the host     | A person, here only            |
| Reflected             | A scan of what exists, stamped with the time and commit of the scan  | Nobody. A new scan replaces it |

## Extending

- A new job is a new name under `tools`.
- A new section is owned by the package that acts on it, which states its
  keys, schema and defaults.
- A new key with a default is added to this document and the suite without a
  new version.

## Not in version 1

Each of these waits for a real case: dependencies between projects, a
project's kind and lifecycle, shared policy from a portfolio, when a workflow
runs (a git hook, a clock, a stage of the work), environments, owners, the
contents of the scan file, and reading a section from or writing one to
another tool's file.

## Why this shape

- Three files, because a file can be shared in only one way.
- A small first version, because a key that nothing reads drifts from the
  truth.
- Gates, merge rules and run limits stay with the tool that enforces them,
  because a rule written in two places drifts.
- Jobs in place of tool names, so a skill works in any project.
- A reader apart from any one tool, so every tool can follow a project's
  rules.
