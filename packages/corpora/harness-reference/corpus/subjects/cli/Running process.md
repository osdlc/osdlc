---
slug: cli/process
category: cli
description: How does a running harness show in the machine's process table, so that another program can recognise it?
valueSchema:
  description: How the process of a running harness is recognised.
  type: object
  properties:
    names:
      description: The basename of the process's first argument, one entry per command name the harness is started by.
      type: array
      items:
        type: string
    marker:
      description: A part of a later argument that is always there, for a harness whose name alone could be another program's.
      type: string
    helper_args:
      description: First arguments, after the name, of processes that carry the harness's name and are not a session, such as a background server or a subcommand that manages the installation.
      type: array
      items:
        type: string
    note:
      description: A caveat the other keys do not carry.
      type: string
  additionalProperties: true
---

What the process of a running harness looks like in `ps`: the name it runs under, and what tells a
session apart from a helper process that shares the name. A program that lists the harness sessions
on a machine needs this to pick them out of the process table. It is distinct from the executable
name, which is what a caller types: a harness can be started by one name and show under another.
