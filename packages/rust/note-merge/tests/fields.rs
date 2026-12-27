//! Merging fields, apart from any text.

use note_merge::{FieldRule, FieldRules, Side, merge_fields};
use yaml_splice::Mapping;
use yaml_splice::parse::parse_mapping;

fn map(yaml: &str) -> Mapping {
    parse_mapping(yaml).expect("test data is a mapping")
}

/// The merged fields as sorted `key=value` text, or the clashing keys. Checks
/// that swapping the sides gives the same.
#[track_caller]
fn merge(
    base: Option<&str>,
    ours: &str,
    theirs: &str,
    rules: &FieldRules,
) -> Result<Mapping, Vec<String>> {
    let base = base.map(map);
    let there = merge_fields(base.as_ref(), &map(ours), &map(theirs), rules);
    let back = merge_fields(base.as_ref(), &map(theirs), &map(ours), rules);
    let sorted = |m: &Mapping| {
        let mut all: Vec<String> = m.iter().map(|(k, v)| format!("{k}={v:?}")).collect();
        all.sort();
        all
    };
    let clashes = |mut keys: Vec<String>| {
        keys.sort();
        keys
    };
    assert_eq!(sorted(&there.fields), sorted(&back.fields));
    assert_eq!(clashes(there.clashes.clone()), clashes(back.clashes));
    if there.clashes.is_empty() {
        Ok(there.fields)
    } else {
        Err(there.clashes)
    }
}

fn set() -> FieldRules {
    FieldRules::none().with("s", FieldRule::Set)
}

#[test]
fn a_set_keeps_additions_and_removals() {
    let ok = |base, ours, theirs| merge(Some(base), ours, theirs, &set()).unwrap();
    assert_eq!(
        ok("s: [a, b]", "s: [b, x]", "s: [a, b, y]"),
        map("s: [b, y, x]")
    );
    assert_eq!(
        ok("s: [a]", "s: [a, x]", "s: [a, x, y]"),
        map("s: [a, x, y]")
    );
    assert_eq!(
        ok("t: 1", "t: 1\ns: [a]", "t: 1\ns: [b]"),
        map("t: 1\ns: [a, b]")
    );
    // One side removed the field, the other added to it.
    assert_eq!(ok("s: [a]", "t: 1", "s: [a, b]\nt: 1"), map("s: [b]\nt: 1"));
    // Both removed everything, one of them the field as well.
    assert_eq!(ok("s: [a]", "t: 1", "s: []\nt: 1"), map("t: 1"));
}

#[test]
fn a_set_keeps_an_order_one_side_chose() {
    let merged = merge(Some("s: [a, b]"), "s: [b, a]", "s: [a, b, c]", &set()).unwrap();
    assert_eq!(merged, map("s: [b, a, c]"));
}

#[test]
fn a_set_that_is_doubtful_clashes() {
    for (base, ours, theirs) in [
        // The same item replaced two ways.
        ("s: [a]", "s: [x]", "s: [y]"),
        // Two new orders.
        ("s: [a, b, c]", "s: [b, a, c]", "s: [a, c, b]"),
        // A repeated item, and values that are no list.
        ("s: [a]", "s: [a, a]", "s: [a, b]"),
        ("s: a", "s: [a, b]", "s: [a, c]"),
        ("s: [a]", "s: [a, {b: 1}]", "s: [a, c]"),
    ] {
        assert_eq!(
            merge(Some(base), ours, theirs, &set()),
            Err(vec!["s".to_string()]),
            "{base} {ours} {theirs}"
        );
    }
}

#[test]
fn the_largest_compares_like_with_like() {
    let rules = FieldRules::none().with("n", FieldRule::Largest);
    let go = |base, ours, theirs| merge(Some(base), ours, theirs, &rules);
    assert_eq!(go("n: 1", "n: 9", "n: 10"), Ok(map("n: 10")));
    assert_eq!(
        go("n: 2026-01-01", "n: 2026-01-09", "n: 2026-01-10"),
        Ok(map("n: 2026-01-10"))
    );
    for (ours, theirs) in [
        ("n: 9", "n: '10'"),
        ("n: 2026-01-09", "n: 2026-01-10T10:00"),
        ("n: 2026-01-09T10:00+01:00", "n: 2026-01-09T10:30+09:00"),
        ("n: b", "n: c"),
        ("n: 9", "m: 1"),
    ] {
        assert!(go("n: 1", ours, theirs).is_err(), "{ours} {theirs}");
    }
}

#[test]
fn with_no_base_an_empty_side_takes_the_other_and_two_values_clash() {
    let rules = FieldRules::default();
    assert_eq!(
        merge(None, "a: 1\nb:\nc: x", "a: 1\nb: 2\nd: y", &rules),
        Ok(map("a: 1\nb: 2\nc: x\nd: y"))
    );
    assert_eq!(merge(None, "a: ''", "a: []", &rules).unwrap().len(), 1);
    assert_eq!(merge(None, "a: ''", "b: 1", &rules), Ok(map("a: ''\nb: 1")));
    assert_eq!(
        merge(None, "tags: [a]", "tags: [b]", &rules),
        Err(vec!["tags".to_string()])
    );
}

#[test]
fn a_mapping_is_one_value_and_its_key_order_does_not_count() {
    let rules = FieldRules::default();
    let go = |ours, theirs| merge(Some("m: {a: 1, b: 2}"), ours, theirs, &rules);
    assert_eq!(
        go("m: {b: 2, a: 1}", "m: {a: 9, b: 2}"),
        Ok(map("m: {a: 9, b: 2}"))
    );
    assert!(go("m: {a: 3, b: 2}", "m: {a: 1, b: 3}").is_err());
}

#[test]
fn it_says_whose_change_each_is() {
    let merge = merge_fields(
        Some(&map("a: 1\nb: 1\nc: 1\nd: 1")),
        &map("a: 2\nb: 1\nc: 3\nd: 1"),
        &map("a: 1\nc: 3\nd: 1"),
        &FieldRules::default(),
    );
    assert_eq!(
        merge.changed,
        [
            ("a".to_string(), Side::Ours),
            ("b".to_string(), Side::Theirs),
            ("c".to_string(), Side::Both),
        ]
    );
}
