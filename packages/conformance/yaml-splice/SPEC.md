# yaml-splice, version 0

**Status: draft, being adopted.** The rules below are what the family is moving to. The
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
- A mapping that repeats a key MUST be refused. Two keys are the same when they are the same
  node, or equal scalars of the same type: `a` and `'a'` are the same key; `1` and `'1'`, and
  `1` and `1.0`, are not. YAML 1.2.2, 3.2.1.1, requires keys to be unique. The YAML test suite
  checks syntax only, so it accepts some documents this rule refuses; the imported sections list
  them as departures.
- An untagged plain scalar resolves by the core schema: `null`, `~` and the empty value are
  null; `true` and `false` are booleans, and `yes`, `no`, `on` and `off` are strings; integers in
  decimal, `0o` octal and `0x` hex; floats, `.inf` and `.nan` included.
- An integer MUST be read exactly, at any size. An implementation whose native number cannot hold
  it uses a type that can.
- An alias is replaced by a copy of its anchored value. An alias that contains itself is refused.
  An implementation MUST refuse a document whose aliases expand past 10,000 nodes in total; the
  spec sets no limit, and this one bounds the work of copying.

### Departures from the spec

Each is deliberate and has cases:

- **Keys are strings.** A scalar key is read as its text. A mapping MUST be refused when a key
  is a collection, or when two keys read as the same text (`1` and `'1'`, `1` and `1.0`): a
  mapping with string keys cannot hold both, and keeping one would lose the other.
- **Merge keys are not applied.** `<<` is a YAML 1.1 feature with no meaning in 1.2, so it reads
  as a plain key. A path through it, and removing or renaming a key in a mapping that has one,
  are refused, because a reader that applies 1.1 merges would see a different result.
- **The alias limit** above.

## Where the implementations stand

| Rule                                    | `yaml-splice` (Rust) 0.4                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| Well-formed YAML 1.2                    | Passes every imported case                                                                   |
| Duplicate keys refused                  | Only through the `_strict` entry points; the default keeps the last value                    |
| Exact integers                          | No: an integer wider than `i64` reads as the nearest float                                   |
| Alias limit                             | Yes, 10,000 nodes                                                                            |
| Keys that are not distinct text refused | No: a collection key reads as `[…]`, and keys that read as the same text keep the last value |
| Merge keys not applied                  | Yes                                                                                          |

The TypeScript package `@osdlc/yaml-splice` runs the Rust crate built to WebAssembly, so it
behaves as the crate does.
