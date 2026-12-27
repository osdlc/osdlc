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
        format!("w{}", self.below(1_000_000_000))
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

/// Two numbered words that one side has in one order and the merge in the
/// other, though the other side has not both and so moved neither.
fn changed_places(ours: &str, theirs: &str, merged: &str) -> Option<(String, String)> {
    let [o, t, m] = [ours, theirs, merged].map(places);
    for (side, other) in [(&o, &t), (&t, &o)] {
        for (x, at_x) in side {
            for (y, at_y) in side {
                let (Some(now_x), Some(now_y)) = (m.get(x), m.get(y)) else {
                    continue;
                };
                let moved = other.contains_key(x) && other.contains_key(y);
                if !moved && (at_x < at_y) != (now_x < now_y) {
                    return Some((x.to_string(), y.to_string()));
                }
            }
        }
    }
    None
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
            // An empty value that is written into the other side's front matter
            // is spelled out.
            if *word == "null" {
                continue;
            }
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
                (1, 0 | 1, 0 | 1) => now <= 1,
                _ => true,
            };
            assert!(fits, "{word:?} is there {now} times\n{}", context());
        }

        // Two numbered words of one side stay in its order, unless the other
        // side has both and so may have moved one.
        if let Some((x, y)) = changed_places(&ours, &theirs, &merged.text) {
            panic!("{x} and {y} changed places\n{}", context());
        }
    }
    // The test means nothing if nearly everything clashes.
    assert!(merges > 5_000, "only {merges} merges");
}

/// The line of each numbered word that is there once.
fn lines_of(text: &str) -> HashMap<&str, (usize, &str)> {
    let once = places(text);
    let mut out = HashMap::new();
    for (at, line) in text.lines().enumerate() {
        for word in line.split(|c: char| !c.is_alphanumeric()) {
            if once.contains_key(word) {
                out.insert(word, (at, line));
            }
        }
    }
    out
}

/// A list of short lines, and what people do to one: tick, reword, add a
/// sentence, add a line, remove a line, move a line.
#[test]
fn words_stay_on_the_line_they_were_written_on() {
    let rules = FieldRules::default();
    let mut random = Random(7);
    let line = |random: &mut Random| {
        let start = random.pick(&["- [ ] ", "- [x] ", "- ", "", "# ", "> ", "1. ", ""]);
        let end = random.pick(&[".", "", ". Then go."]);
        let gap = random.pick(&["\n", "\n", "\n\n"]);
        format!("{start}Call {}{end}{gap}", random.word())
    };
    let mut merges = 0;
    for round in 0..30_000 {
        let base: Vec<String> = (0..1 + random.below(4))
            .map(|_| line(&mut random))
            .collect();
        let mut sides = [base.clone(), base.clone()];
        for side in &mut sides {
            for _ in 0..1 + random.below(3) {
                let at = random.below(side.len() + 1);
                if at == side.len() || random.below(3) == 0 {
                    side.insert(at, line(&mut random));
                    continue;
                }
                match random.below(5) {
                    0 => side[at] = side[at].replace("[ ]", "[x]"),
                    1 => side[at] = side[at].replace("Call", &random.word()),
                    2 => {
                        let end = side[at].trim_end().len();
                        side[at].insert_str(end, &format!(" Ask {}.", random.word()));
                    }
                    3 => drop(side.remove(at)),
                    // Every other round moves no line, so that the order can be
                    // checked below.
                    _ if round % 2 == 0 => {}
                    _ => {
                        let moved = side.remove(at);
                        let to = random.below(side.len() + 1);
                        side.insert(to, moved);
                    }
                }
            }
        }
        let [base, ours, theirs] = [base.concat(), sides[0].concat(), sides[1].concat()];
        let Outcome::Merged(merged) = merge_notes(Some(&base), &ours, &theirs, &rules) else {
            continue;
        };
        merges += 1;
        if round % 2 == 0
            && let Some((x, y)) = changed_places(&ours, &theirs, &merged.text)
        {
            panic!(
                "round {round}: {x} and {y} changed places\n{base:?}\n{ours:?}\n{theirs:?}\n{:?}",
                merged.text
            );
        }
        let [b, o, t, m] = [&base, &ours, &theirs, &merged.text].map(|text| lines_of(text));
        for (side, other) in [(&o, &t), (&t, &o)] {
            // Words of this side on lines that the other side left as they were.
            let free = |word: &&&str| match (b.get(**word), other.get(**word)) {
                (Some((_, old)), Some((_, now))) => old == now,
                (old, now) => old.is_none() && now.is_none(),
            };
            for x in side.keys().filter(free) {
                for y in side.keys().filter(free) {
                    let (Some(now_x), Some(now_y)) = (m.get(x), m.get(y)) else {
                        continue;
                    };
                    assert_eq!(
                        side[x].0 == side[y].0,
                        now_x.0 == now_y.0,
                        "round {round}: {x} and {y}\n{base:?}\n{ours:?}\n{theirs:?}\n{:?}",
                        merged.text
                    );
                }
            }
        }
    }
    assert!(merges > 5_000, "only {merges} merges");
}

/// One side ticks tasks. The other adds, removes, rewords and replaces some.
/// A tick must be on the task it was made on, whatever is around it.
#[test]
fn a_tick_stays_on_its_task() {
    let rules = FieldRules::default();
    let mut random = Random(11);
    let task = |random: &mut Random| -> Vec<String> {
        let verb = random.pick(&["Call", "Buy", "Ask"]).to_string();
        let mut words = vec![verb];
        words.extend((0..1 + random.below(3)).map(|_| random.word()));
        words
    };
    let mut merges = 0;
    for round in 0..20_000 {
        let gap = random.pick(&["\n", "\n\n", "\n\n\n"]);
        let text = |tasks: &[(bool, Vec<String>)]| -> String {
            tasks
                .iter()
                .map(|(done, words)| {
                    let mark = if *done { "x" } else { " " };
                    format!("- [{mark}] {}{gap}", words.join(" "))
                })
                .collect()
        };
        let base: Vec<_> = (0..1 + random.below(4))
            .map(|_| (false, task(&mut random)))
            .collect();
        let mut ours = base.clone();
        for task in &mut ours {
            task.0 = random.below(2) == 0;
        }
        let mut theirs = base.clone();
        for _ in 0..1 + random.below(4) {
            let at = random.below(theirs.len() + 1);
            if at == theirs.len() || random.below(3) == 0 {
                theirs.insert(at, (false, task(&mut random)));
                continue;
            }
            let words = &mut theirs[at].1;
            let word = random.below(words.len());
            match random.below(5) {
                0 => drop(theirs.remove(at)),
                1 => *words = task(&mut random),
                2 => words.push(random.word()),
                _ => words[word] = random.word(),
            }
        }
        let [base_text, ours_text, theirs_text] = [&base, &ours, &theirs].map(|x| text(x));
        let Outcome::Merged(merged) =
            merge_notes(Some(&base_text), &ours_text, &theirs_text, &rules)
        else {
            continue;
        };
        merges += 1;
        for line in merged.text.lines().filter(|line| !line.is_empty()) {
            // The old task that this line has numbered words of.
            let from: Vec<bool> = ours
                .iter()
                .filter(|(_, words)| {
                    words
                        .iter()
                        .any(|word| numbered(word) && line.split(' ').any(|x| x == word))
                })
                .map(|(done, _)| *done)
                .collect();
            let ticked = line.starts_with("- [x]");
            // With half of the words the same, a task counts as reworded: here
            // the verb of a task of two words.
            let half = ours.iter().any(|(done, words)| {
                *done && words.len() == 2 && line.contains(&format!(" {} ", words[0]))
            });
            assert!(
                from == [ticked] || (from.is_empty() && (!ticked || half)),
                "round {round}: {line:?}\n{base_text:?}\n{ours_text:?}\n{theirs_text:?}\n{:?}",
                merged.text
            );
        }
    }
    assert!(merges > 5_000, "only {merges} merges");
}

/// The same with few words, so that most of them are in more than one task, and
/// with tasks that move. A task that is still there keeps its own box.
#[test]
fn a_tick_stays_on_a_task_that_moved() {
    let rules = FieldRules::default();
    let mut random = Random(13);
    let task = |random: &mut Random| -> String {
        let words = ["milk", "eggs", "rye", "bread", "for", "Sam"];
        let count = 1 + random.below(3);
        let words: Vec<_> = (0..count).map(|_| random.pick(&words)).collect();
        words.join(" ")
    };
    let mut merges = 0;
    for round in 0..20_000 {
        let gap = random.pick(&["\n", "\n\n"]);
        let text = |tasks: &[String], done: &[String]| -> String {
            let line = |task: &String| {
                let mark = if done.contains(task) { "x" } else { " " };
                format!("- [{mark}] {task}{gap}")
            };
            tasks.iter().map(line).collect()
        };
        let mut base: Vec<String> = (0..1 + random.below(5))
            .map(|_| task(&mut random))
            .collect();
        base.sort();
        base.dedup();
        for i in 0..base.len() {
            let with = random.below(base.len());
            base.swap(i, with);
        }
        let mut done = base.clone();
        done.retain(|_| random.below(2) == 0);
        let mut theirs = base.clone();
        for _ in 0..1 + random.below(3) {
            let at = random.below(theirs.len() + 1);
            if at == theirs.len() || random.below(3) == 0 {
                theirs.insert(at, task(&mut random));
                continue;
            }
            let old = theirs.remove(at);
            match random.below(4) {
                0 => {}
                1 => theirs.insert(at, format!("{} {old}", task(&mut random))),
                2 => theirs.insert(at, format!("{old} {}", task(&mut random))),
                _ => theirs.insert(random.below(theirs.len() + 1), old),
            }
        }
        let texts = [text(&base, &[]), text(&base, &done), text(&theirs, &[])];
        let [base_text, ours_text, theirs_text] = &texts;
        let outcome = merge_notes(Some(base_text), ours_text, theirs_text, &rules);
        let Outcome::Merged(merged) = outcome else {
            continue;
        };
        merges += 1;
        for task in &base {
            // Two with one text cannot be told apart.
            if theirs.iter().filter(|x| *x == task).count() != 1 {
                continue;
            }
            let mark = if done.contains(task) { "x" } else { " " };
            assert!(
                merged
                    .text
                    .lines()
                    .any(|line| line == format!("- [{mark}] {task}")),
                "round {round}: {task:?}\n{texts:#?}\n{:?}",
                merged.text
            );
        }
    }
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
