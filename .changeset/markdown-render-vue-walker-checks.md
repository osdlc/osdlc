---
'@osdlc/markdown-render-vue': patch
---

Security: with the sanitizer off (`sanitize: false`), its schema widened to allow such markup, or a tree a host built itself, seven ways to get script past the walker's own checks are closed. Notes rendered with the default sanitizer were not affected.

- An attribute name that starts with `^` or `.` is refused. Vue strips the mark, so `^onclick` and `^href` arrived as `onclick` and `href` unchecked.
- `protocol` is refused. Vue set it as a property, which turned a `mailto:` link into a `javascript:` one.
- A property named `__proto__`, in any case, is refused. It gave the element inherited props that nothing checked. Only a tree a host builds, from stored JSON for example, can hold one.
- A tag name with a space, a slash or `>` in it is refused. Vue's server renderer wrote it out as markup. Only a tree a host builds can hold one.
- A prefixed element name, such as `svg:script`, is checked by the part after the prefix.
- SVG animation of an `href` or an `on*` attribute is refused.
- `<base>` is refused, since it moves where the page's own relative scripts load from. So is `<webview>`.

A URL held as an object, such as a `URL`, is now checked too.
