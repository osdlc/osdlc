# Inline content in tables

Tests inline markup inside cells: emphasis, code, links, wikilinks, escaped pipes, and pipes inside code.

| Kind | Example | Notes |
| --- | --- | --- |
| Bold | **strong text** | double asterisks |
| Italic | *slanted text* | single asterisks |
| Code | `let x = 1` | backticks |
| Link | [example](https://example.com) | markdown link |
| Wikilink | [[Getting Started]] | resolves in the demo |
| Aliased wikilink | [[Getting Started\|start here]] | pipe escaped inside a wikilink |
| Escaped pipe | a \| b | backslash before the pipe |
| Code pipe | `a \| b` | pipe escaped inside code |
| Mixed | **bold** and `code` and [[Ideas]] | several in one cell |
| Highlight | ==marked== | highlight syntax |
| Math | $x^2 + y^2$ | inline KaTeX |
| Image | ![sun](data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22400%22%20height%3D%22300%22%3E%3Crect%20width%3D%22400%22%20height%3D%22300%22%20fill%3D%22%23e0a458%22%2F%3E%3Ccircle%20cx%3D%22200%22%20cy%3D%22150%22%20r%3D%2290%22%20fill%3D%22%23fff%22%2F%3E%3C%2Fsvg%3E) | markdown image, large source |
| Embed | ![[img.png]] | image embed through the provider |
| Relative image | ![mountains](img.png) | relative path through the provider |

Text after the table stays outside it.
