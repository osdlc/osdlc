# Field notes

Callouts carry most of the structure in this note.

> [!note] Outer note
> The outer callout has its own body text.
>
> > [!warning] Nested warning
> > This warning lives inside the note above it.
> > Its second line stays inside the nesting.
>
> Back at the outer level after the nested block.

A paragraph between callouts keeps them separate.

> [!note]- Folded by default
> The trailing dash makes this callout foldable and collapsed.
> Readers expand it on demand.

> [!tip] Checklist and code together
> Steps to reproduce:
>
> - install dependencies
> - run the build
> - inspect the output
>
> ```sh
> bun install
> bun run build
> ```
>
> The fence above stays inside the callout.

Plain text ends the note.
