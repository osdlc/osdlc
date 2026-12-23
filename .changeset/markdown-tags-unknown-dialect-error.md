---
"@osdlc/markdown-tags": patch
---

Fixed: `inlineTags` and `tagAt` throw the documented `RangeError` for every unknown dialect. A `BigInt`, an object that refers to itself or an object whose `toJSON` throws gave another error, and the message for a symbol, a function, `NaN` or `Infinity` named the wrong value.
