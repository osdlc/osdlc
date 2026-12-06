---
slug: cli/process-record
category: cli
description: Does the harness keep a file for each running process that names its session, and where?
valueSchema:
  description: The file a running harness process keeps about itself.
  type: object
  properties:
    supported:
      description: 'Whether the harness supports it: true, false, or "partial" where only part works.'
      type:
        - boolean
        - string
      enum:
        - true
        - false
        - partial
    path:
      description: The file's path, starting with ~/, with {pid} for the process id.
      type: string
    id_field:
      description: The key that holds the harness's own session id.
      type: string
    fields:
      description: Other keys seen in the file that a reader may want, such as cwd.
      type: array
      items:
        type: string
    removed_on_exit:
      description: Whether the file is gone once the process has ended.
      type: boolean
    note:
      description: A caveat the other keys do not carry.
      type: string
    basis:
      description: "How an answer of false or absent is known: stated in the docs, left out of the help
        text, or never mentioned."
      enum:
        - documented
        - omitted-from-help
        - undocumented
  additionalProperties: true
---

A file the harness writes for each of its running processes, keyed by process id, that holds the id
of the session the process has open. With it, another program can go from a process it found in
the process table to the harness's own session id without the id being on the command line. It is
distinct from the session store, which holds the conversation and is keyed by session.
