# yaml-splice, version 0

**Status: in force for the Rust crate and the TypeScript package from 0.5.** The rules below are what the family reads by. The
"Where the implementations stand" section says what each implementation does today. It lives
here, beside its [conformance cases](README.md).

## Purpose

yaml-splice edits fields of a YAML mapping in place, on bytes: set, remove or rename a field,
and every byte outside the edited span stays as it was. To edit a document it must first read
it, and it reads YAML as the YAML specification says, so a document means the same thing to
yaml-splice as to any conforming YAML 1.2 processor.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## Sources

Each kind of decision has one source. Where two disagree, the one higher in this table wins.

| Decision                                         | Source                                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Whether text is YAML, and its structure          | [YAML 1.2.2](https://yaml.org/spec/1.2.2/), checked by the [YAML test suite](https://github.com/yaml/yaml-test-suite) |
| What an untagged scalar means                    | The YAML 1.2 core schema ([10.3](https://yaml.org/spec/1.2.2/#103-core-schema))                                       |
| How a new value is written                       | `stringify` of the npm `yaml` package, version 2, at line width 0                                                     |
| Which bytes an edit changes, and what it refuses | This family's own cases                                                                                               |

The spec does not say how a value is written, so the family follows the most used JavaScript
YAML writer, which keeps files written from any implementation byte-identical. Line width 0
turns off folding, so an edit never rewraps a long string.

## Rule

### Reading

- A document that is not well-formed YAML 1.2 MUST be refused. An implementation MUST NOT edit
  a partial parse.
- A mapping that repeats a key MUST be refused (`duplicate_key`). YAML 1.2.2, 3.2.1.1, requires
  keys to be unique. Two scalar keys are the same when they have the same type and the same
  canonical form (3.2.1.3), an alias standing for the node it names: `a` and `'a'`, `~` and
  `null`, `1` and `0x1`, and `.nan` and `.NaN` are the same key; `1` and `'1'`, `1` and `1.0`,
  and `0.0` and `-0.0` are not. The YAML test suite checks syntax only, so it accepts some
  documents this rule refuses; the imported sections list them as departures.
- An untagged plain scalar resolves by the core schema: `null`, `~` and the empty value are
  null; `true` and `false` are booleans, and `yes`, `no`, `on` and `off` are strings; integers in
  decimal, `0o` octal and `0x` hex; floats, `.inf` and `.nan` included.
- An integer MUST be read exactly, at any size. An implementation whose native number cannot hold
  it uses a type that can.
- An alias is replaced by a copy of its anchored value. An alias that contains itself is refused.
  An implementation MUST refuse a document whose aliases expand past 10,000 nodes in total; the
  spec sets no limit, and this one bounds the work of copying.

- Where a document breaks more than one rule, the first problem met reading it from the start
  is reported. A mapping entry is checked once its key and its value have been read, so a problem
  inside the value comes first. An entry's key is checked against the keys before it in this
  order: a sequence or mapping (`collection_key`), the same key (`duplicate_key`), the same text
  (`key_collision`). An alias is checked where it stands: one inside the node it names, or one
  that takes the expansion past the limit, is `invalid_yaml`. In `{1: a, '1': b, [x]: c}` the
  second entry collides before the third is read, so the kind is `key_collision`.

### Departures from the spec

Each is deliberate and has cases:

- **Keys are strings.** A scalar key is read as its text, which is what `toJS` of the npm `yaml`
  package makes of it: null is the empty string, a boolean or a number is JavaScript's
  `String(value)` (`1.0` is `1`, `.nan` is `NaN`, `-0.0` is `0`), and a string is itself. A
  mapping MUST be refused when a key is a sequence or a mapping (`collection_key`), or when two
  keys read as the same text (`key_collision`: `1` and `'1'`, `1` and `1.0`): a mapping with
  string keys cannot hold both, and keeping one would lose the other.
- **Merge keys are not applied.** `<<` is a YAML 1.1 feature with no meaning in 1.2, so it reads
  as a plain key. A path through it, and removing or renaming a key in a mapping that has one,
  are refused, because a reader that applies 1.1 merges would see a different result.
- **The alias limit** above.

## Where the implementations stand

| Rule                                    | `yaml-splice` (Rust) 0.5 | `@osdlc/yaml-splice` (TypeScript) 0.5 |
| --------------------------------------- | ------------------------ | ------------------------------------- |
| Well-formed YAML 1.2                    | Yes                      | Yes                                   |
| Duplicate keys refused                  | Yes                      | Yes                                   |
| Exact integers                          | Yes, `Value::BigInt`     | Yes, `bigint`                         |
| Alias limit                             | Yes, 10,000 nodes        | Yes, 10,000 nodes                     |
| Keys that are not distinct text refused | Yes                      | Yes                                   |
| Merge keys not applied                  | Yes                      | Yes                                   |

Both pass every case of every section, with no skips.

Known gaps, found by comparing the two outside the cases, and open:

| Gap                                                                                                                     | Rust 0.5 | TypeScript 0.5 |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | -------------- |
| A lone carriage return as a line break (`b-break`) is refused, from the `yaml` package                                  | Reads it | Refuses it     |
| A tab between `:` and a value (`a:\t1`) is refused, from `saphyr-parser`                                                | Refuses  | Reads it       |
| Writing a double-quoted string, the fold decision counts code points where `yaml` counts UTF-16 units                   | Differs  | Differs        |
| A nested edit counts indent columns in UTF-8 bytes, so a key after a non-ASCII anchor name is refused (`InvalidResult`) | Refuses  | Refuses        |
| A multi-line double-quoted string `Set` into a flow mapping is written with continuation lines at column 0              | Writes   | Refuses        |
