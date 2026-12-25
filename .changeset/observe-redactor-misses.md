---
"@osdlc/observe": patch
---

Security: the redactor let some secrets through, and now replaces them:

- a path-like value under a key that only ends in `PWD` (`DB_PWD=/...`, `db.pwd=/...`, `?user=u&pwd=/...`, `Uid=sa;Pwd=/...`). Unquoted paths under `PWD` and `OLDPWD` stay;
- in `redactJson`, a number under a key that holds `min`, `count` or another count word inside a longer word (`adminPassword`, `accountToken`), and a value under `tokenString`, `tokenSource` and other keys where an `s` follows `token` without making a plural;
- the rest of a cookie or digest header after a quoted value (`theme="dark"; sid=...`), or past 2000 or 400 characters;
- a quoted value longer than 2000 characters, or one of 6 characters or more cut off before its closing quote, unless it starts with a space or with punctuation that follows a string (`log("token:", token)`);
- keys and values in JSON inside a string (`\"password\":\"...\"`);
- in `redactJson`, a `BigInt` under a secret key, a boxed string (`new String(...)`) under `session`, and the items of an array, `Set` or `Map` whose own `toJSON` hides them.

In `redactJson`, a number under a key such as `passwordmaxlength`, `tokensperminute` or `token_expiry_minutes` is now replaced too: a count word must stand as a word of its own (`password_max_length`, `tokenLimit`).

The comma in `{"stdout":"Password:","exit":1}` is no longer taken for a value.

A bare value that reads as code or as a token count is now recognised in JSON inside a string too, where the backslash after it used to get it redacted.
