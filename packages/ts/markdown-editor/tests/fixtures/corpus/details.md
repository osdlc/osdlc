# FAQ

Common questions, collapsed by default.

<details>
<summary>How do I install it?</summary>

Run `bun add obsidian-editor` and import the extension list.

</details>

<details open>
<summary>Is there a demo?</summary>

Yes — this one starts expanded because of the `open` attribute.

- Point one
- Point two

</details>

## A non-details HTML block

<div class="note-box">
  <p>This block is plain HTML, not a disclosure widget.</p>
</div>

Text after the div closes out the document.

## Appended coverage

A single-node details, no blank lines inside:

<details><summary>Inline pair</summary>All in one HTML block.</details>

Nested details, matched by depth:

<details>
<summary>Outer</summary>

<details open>
<summary>Inner</summary>

Inner body text.

</details>

Outer tail text.

</details>

An unclosed opener stays plain text:

<details>
<summary>Never closed</summary>
