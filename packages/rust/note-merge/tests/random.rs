//! Random edits: what must hold for every merge.

use std::collections::HashMap;

use note_merge::{FieldRules, Outcome, merge_notes};

/// A small generator with a fixed start, so that a failure repeats.
struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        // xorshift64
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % n as u64).expect("below a usize")
    }

    fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
        from[self.below(from.len())]
    }

    /// A word that is most likely nowhere else.
    fn word(&mut self) -> String {
        format!("w{}", self.below(1_000_000))
    }
}

const PIECES: &[&str] = &[
    "alpha",
    "beta",
    "gamma",
    "100",
    "2026-12-26",
    " ",
    " ",
    " ",
    "\n",
    "\n",
    "\n\n",
    "\n- ",
    "\n- [ ] ",
    "\n# ",
    ".",
    ", ",
    "[[A b]]",
    "`x y`",
    "\n```\n",
    "\r\n",
    "é",
    "**",
    "|",
];

const FIELDS: &[&str] = &[
    "title: One\n",
    "title: 'Two'\n",
    "status: a # note\n",
    "status: b\n",
    "tags: [x, y]\n",
    "tags: [y, z]\n",
    "tags:\n  - x # why\n  - w\n",
    "n: 1\n",
    "# comment\n",
    "n: 2\n",
    "\n",
];

fn note(random: &mut Random) -> String {
    let mut out = String::new();
    if random.below(2) == 0 {
        out.push_str("---\n");
        for _ in 0..random.below(5) {
            out.push_str(random.pick(FIELDS));
        }
        out.push_str("---\n");
    }
    for _ in 0..random.below(40) {
        match random.below(3) {
            0 => out.push_str(&random.word()),
            _ => out.push_str(random.pick(PIECES)),
        }
    }
    out
}

/// Replaces, removes or adds a few runs of characters.
fn edited(random: &mut Random, text: &str) -> String {
    let mut chars: Vec<char> = text.chars().collect();
    for _ in 0..1 + random.below(3) {
        let at = random.below(chars.len() + 1);
        let end = (at + random.below(8)).min(chars.len());
        let new = match random.below(4) {
            0 => String::new(),
            1 => random.pick(FIELDS).to_string(),
            2 => random.word(),
            _ => random.pick(PIECES).to_string(),
        };
        chars.splice(at..end, new.chars());
    }
    chars.into_iter().collect()
}

fn words(text: &str) -> HashMap<&str, usize> {
    let mut out = HashMap::new();
    for word in text.split(|c: char| !c.is_alphanumeric()) {
        *out.entry(word).or_default() += 1;
    }
    out.remove("");
    out
}

fn numbered(word: &str) -> bool {
    word.strip_prefix('w')
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
}

/// The place in the order of each numbered word that is there once.
fn places(text: &str) -> HashMap<&str, usize> {
    let counts = words(text);
    text.split(|c: char| !c.is_alphanumeric())
        .enumerate()
        .filter(|(_, word)| numbered(word) && counts.get(word) == Some(&1))
        .map(|(at, word)| (word, at))
        .collect()
}

#[test]
fn any_merge_is_repeatable_symmetric_and_loses_nothing() {
    let rules = FieldRules::default();
    let mut random = Random(0x9E37_79B9_7F4A_7C15);
    let mut merges = 0;
    for round in 0..30_000 {
        let base = note(&mut random);
        let ours = edited(&mut random, &base);
        let theirs = edited(&mut random, &base);
        let there = merge_notes(Some(&base), &ours, &theirs, &rules);
        let back = merge_notes(Some(&base), &theirs, &ours, &rules);
        let context = || format!("round {round}\n{base:?}\n{ours:?}\n{theirs:?}\n{there:#?}");
        let (merged, back) = match (&there, &back) {
            (Outcome::Merged(x), Outcome::Merged(y)) => (x, y),
            (Outcome::Conflict(x), Outcome::Conflict(y)) => {
                assert!(!x.clashes.is_empty(), "{}", context());
                assert_eq!(x.base.as_deref(), Some(base.as_str()));
                assert_eq!((&x.ours, &x.theirs), (&ours, &theirs));
                assert_eq!(x.clashes.len(), y.clashes.len(), "{}", context());
                continue;
            }
            _ => panic!("only one way round merges: {}", context()),
        };
        assert_eq!(merged.text, back.text, "{}", context());
        merges += 1;

        // No word is there that neither side has.
        let sides = format!("{ours}\n{theirs}");
        let known = words(&sides);
        for word in words(&merged.text).keys() {
            assert!(known.contains_key(word), "{word:?} is new\n{}", context());
        }

        // Follow each numbered word that no version repeats. (Which of two
        // equal words an edit removed is a guess for any diff.)
        let [b, o, t, m] = [&base, &ours, &theirs, &merged.text].map(|text| words(text));
        for word in b
            .keys()
            .chain(o.keys())
            .chain(t.keys())
            .filter(|word| numbered(word))
        {
            let count = |of: &HashMap<&str, usize>| of.get(word).copied().unwrap_or(0);
            let now = count(&m);
            let fits = match (count(&b), count(&o), count(&t)) {
                // Added by one side: there once.
                (0, 1, 0) | (0, 0, 1) => now == 1,
                // Added by both, at one place or two.
                (0, 1, 1) => now == 1 || now == 2,
                // Nobody removed it.
                (1, 1, 1) => now >= 1,
                (1, 0, 0) => now == 0,
                // Removed by one side, and perhaps moved by the other.
                (1, _, _) => now <= 1,
                _ => true,
            };
            assert!(fits, "{word:?} is there {now} times\n{}", context());
        }

        // Two numbered words of one side stay in its order, unless the other
        // side has both and so may have moved one.
        let [o, t, m] = [&ours, &theirs, &merged.text].map(|text| places(text));
        for (side, other) in [(&o, &t), (&t, &o)] {
            for (x, at_x) in side {
                for (y, at_y) in side {
                    let (Some(now_x), Some(now_y)) = (m.get(x), m.get(y)) else {
                        continue;
                    };
                    let moved = other.contains_key(x) && other.contains_key(y);
                    assert!(
                        moved || (at_x < at_y) == (now_x < now_y),
                        "{x} and {y} changed places\n{}",
                        context()
                    );
                }
            }
        }
    }
    // The test means nothing if nearly everything clashes.
    assert!(merges > 5_000, "only {merges} merges");
}

#[test]
fn edits_to_different_lines_give_exactly_both() {
    let rules = FieldRules::default();
    let mut random = Random(42);
    for _ in 0..5_000 {
        let count = 3 + random.below(12);
        let base: Vec<String> = (0..count)
            .map(|i| format!("line {i} of this note\n"))
            .collect();
        let (mut ours, mut theirs, mut expected) = (base.clone(), base.clone(), base.clone());
        // Each line has one owner, and no two owners are neighbours.
        for i in 0..count {
            let new = match random.below(3) {
                0 => String::new(),
                1 => format!("changed {i}\n"),
                _ => format!("line {i} of this note\nadded {i}\n"),
            };
            match i % 4 {
                0 if random.below(2) == 0 => ours[i].clone_from(&new),
                2 if random.below(2) == 0 => theirs[i].clone_from(&new),
                _ => continue,
            }
            expected[i] = new;
        }
        let [base, ours, theirs, expected] = [base, ours, theirs, expected].map(|l| l.concat());
        match merge_notes(Some(&base), &ours, &theirs, &rules) {
            Outcome::Merged(merged) => assert_eq!(merged.text, expected),
            Outcome::Conflict(conflict) => panic!("{conflict:#?}"),
        }
    }
}
