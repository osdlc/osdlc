//! What merging whole notes gives, case by case.

use note_merge::{
    Change, Clash, FieldRule, FieldRules, Outcome, Place, Reason, Side, Source, merge_notes,
};

fn rules() -> FieldRules {
    FieldRules::default()
}

/// Merges both ways round, checks that they agree, and gives the text.
#[track_caller]
fn merged(base: &str, ours: &str, theirs: &str) -> String {
    let there = merge_notes(Some(base), ours, theirs, &rules());
    let back = merge_notes(Some(base), theirs, ours, &rules());
    match (there, back) {
        (Outcome::Merged(x), Outcome::Merged(y)) => {
            assert_eq!(x.text, y.text, "the order of the sides changed the result");
            x.text
        }
        other => panic!("no merge: {other:#?}"),
    }
}

/// The clashes, after checking that all three versions came back whole and
/// that the other way round clashes in the same places.
#[track_caller]
fn clashes(base: Option<&str>, ours: &str, theirs: &str) -> Vec<Clash> {
    let there = merge_notes(base, ours, theirs, &rules());
    let back = merge_notes(base, theirs, ours, &rules());
    let (Outcome::Conflict(x), Outcome::Conflict(y)) = (there, back) else {
        panic!("merged, both or one way round");
    };
    assert_eq!(x.base.as_deref(), base);
    assert_eq!((x.ours.as_str(), x.theirs.as_str()), (ours, theirs));
    assert_eq!((y.ours.as_str(), y.theirs.as_str()), (theirs, ours));
    assert_eq!(x.clashes.len(), y.clashes.len());
    for (x, y) in x.clashes.iter().zip(&y.clashes) {
        assert_eq!((x.reason, &x.place), (y.reason, &y.place));
        assert_eq!((&x.ours, &x.theirs), (&y.theirs, &y.ours));
    }
    x.clashes
}

#[track_caller]
fn clash(base: &str, ours: &str, theirs: &str) -> Clash {
    let mut all = clashes(Some(base), ours, theirs);
    assert_eq!(all.len(), 1, "{all:#?}");
    all.remove(0)
}

#[track_caller]
fn changes(base: &str, ours: &str, theirs: &str) -> Vec<Change> {
    match merge_notes(Some(base), ours, theirs, &rules()) {
        Outcome::Merged(merged) => merged.changes,
        other => panic!("no merge: {other:#?}"),
    }
}

// The cases of the library assessment.

#[test]
fn different_words_in_one_long_line_merge() {
    assert_eq!(
        merged(
            "The boat leaves the harbour at nine and comes back late.\n",
            "The ferry leaves the harbour at nine and comes back late.\n",
            "The boat leaves the harbour at nine and comes back early.\n",
        ),
        "The ferry leaves the harbour at nine and comes back early.\n"
    );
}

#[test]
fn neighbouring_list_items_merge() {
    assert_eq!(
        merged(
            "- one\n- two\n- three\n",
            "- one!\n- two\n- three\n",
            "- one\n- two!\n- three\n"
        ),
        "- one!\n- two!\n- three\n"
    );
}

#[test]
fn a_ticked_box_and_a_reworded_task_merge() {
    assert_eq!(
        merged(
            "- [ ] Call plumber\n",
            "- [x] Call plumber\n",
            "- [ ] Phone the plumber\n"
        ),
        "- [x] Phone the plumber\n"
    );
    // Half of the words is enough, also when it is another task: see "What it
    // does not do" in the README.
    assert_eq!(
        merged("- [ ] Call Sam\n", "- [x] Call Sam\n", "- [ ] Call Bob\n"),
        "- [x] Call Bob\n"
    );
}

#[test]
fn two_amounts_clash() {
    let clash = clash(
        "Pay 100 dollars\n",
        "Pay 150 dollars\n",
        "Pay 200 dollars\n",
    );
    assert_eq!(clash.reason, Reason::BothChanged);
    assert_eq!(clash.place, Place::Body);
    assert_eq!(clash.base.unwrap().text, "Pay 100 dollars\n");
    assert_eq!(clash.ours.unwrap().text, "Pay 150 dollars\n");
    assert_eq!(clash.theirs.unwrap().text, "Pay 200 dollars\n");
}

#[test]
fn two_values_of_a_field_clash() {
    let clash = clash(
        "---\ntitle: A\nstatus: draft\n---\n",
        "---\ntitle: A\nstatus: done\n---\n",
        "---\ntitle: A\nstatus: review\n---\n",
    );
    assert_eq!(clash.place, Place::Field("status".into()));
    let ours = clash.ours.unwrap();
    assert_eq!((ours.line, ours.text.as_str()), (3, "status: done"));
    assert_eq!(clash.theirs.unwrap().text, "status: review");
}

#[test]
fn a_sentence_does_not_move_to_a_paragraph_the_other_side_added() {
    let base = "It writes a line in `x.log`.\n";
    let ours = "It writes a line in `x.log`. It stops on an error.\n";
    let theirs = "It writes a line in the log.\n\nA draft is kept for a week.\n";
    assert_eq!(
        merged(base, ours, theirs),
        "It writes a line in the log. It stops on an error.\n\nA draft is kept for a week.\n"
    );
    assert_eq!(
        merged(
            "One old thing here.\n",
            "One new thing here.\n",
            "One old thing here.\n\nAnother paragraph.\n"
        ),
        "One new thing here.\n\nAnother paragraph.\n"
    );
}

#[test]
fn a_sentence_does_not_move_to_a_line_the_other_side_added() {
    assert_eq!(
        merged(
            "It writes a line in `x.log`.\n",
            "It writes a line in `x.log`. It stops on an error.\n",
            "It writes a line in the log.\n- A draft is kept for a week.\n",
        ),
        "It writes a line in the log. It stops on an error.\n- A draft is kept for a week.\n"
    );
    // Neither new line is clearly the old one.
    let clash = clash(
        "- Call the plumber.\n",
        "- Call the plumber. Ask about the boiler.\n",
        "- Call Sam.\n- Buy paint.\n",
    );
    assert_eq!(clash.reason, Reason::BothChanged);
}

/// Merging line 1 by itself would put the new item under "Intro.".
#[test]
fn a_line_added_under_a_sentence_that_the_other_side_moved_clashes() {
    let clash = clash(
        "Intro. Details here.\n\nOther text.\nLast line\n",
        "Intro.\n\nDetails here.\n\nOther text. Last line\n",
        "Intro. Details here.\n- More details.\n\nOther text.\nLast line\n",
    );
    assert_eq!(clash.reason, Reason::BothChanged);
}

#[test]
fn an_edit_beside_text_that_the_other_side_moved_clashes() {
    for (base, ours, theirs) in [
        (
            "- Draft plan\n- Book room.\n- Order food.\n",
            "- Book room today.\n- Send invites now.\n- Order food.\n",
            "- Draft plan\n- Review plan\n- Book room.\n- Order food.\n",
        ),
        (
            "1. Draft plan\n- Book room.\n- Order food.\n",
            "- Book room today.\n- Send invites now.\n- Order food.\n",
            "1. Draft plan\n1. Review plan.\n\n- Book room.\n- Order food.\n",
        ),
        (
            "Intro. Details here.\nMiddle.\n",
            "Intro.\nMiddle.\nDetails here.\n",
            "Intro. Details here.\n- More details.\nMiddle.\n",
        ),
        (
            "Intro. Details here. Old stuff.\nMiddle.\n",
            "Intro.\nMiddle.\nDetails here.\n",
            "Intro. Details here. Old stuff.\n- More details.\nMiddle.\n",
        ),
        // The words of the moved line are elsewhere too.
        (
            "- [ ] milk\n- [ ] eggs\n- [ ] bread\n",
            "- [ ] milk\n- [ ] eggs\n- [x] bread\n",
            "- [ ] bread\n- [ ] milk\n- [ ] eggs\n- [ ] rye bread\n",
        ),
        (
            "- milk\n- eggs\n- bread\n",
            "- milk\n- eggs\n- bread (2 loaves)\n",
            "- bread\n- milk\n- eggs\n- rye bread\n",
        ),
        (
            "Plan the week. Call Sam.\nMiddle.\n\nDone: Call Sam on Monday.\n",
            "Plan the week.\nMiddle.\nCall Sam.\n\nDone: Call Sam on Monday.\n",
            "Plan the week. Call Sam.\n- Ask about keys.\nMiddle.\n\nDone: Call Sam on Monday.\n",
        ),
        (
            "- Call Sam. Book room.\n",
            "- Book room.\n- Call Sam. Ask about keys.\n",
            "- Call Sam. Book room. Bring laptop.\n",
        ),
    ] {
        clashes(Some(base), ours, theirs);
    }
}

/// A line that one side kept stays itself, whatever that side did beside it.
#[test]
fn an_edit_stays_on_its_line_when_the_other_side_changes_the_lines_beside_it() {
    for (base, ours, theirs, both) in [
        (
            "- [ ] Pay rent\n- [ ] Call Sam\n",
            "- [ ] Call Sam\n- [ ] Buy paint\n",
            "- [ ] Pay rent\n- [x] Call Sam\n",
            "- [x] Call Sam\n- [ ] Buy paint\n",
        ),
        (
            "- [x] Pay rent.\n- Call Sam.\n",
            "- Call Sam.\n- Buy paint.\n",
            "- [x] Pay rent.\n- Call Sam. Ask about the boiler.\n",
            "- Call Sam. Ask about the boiler.\n- Buy paint.\n",
        ),
        (
            "- [ ] Pay rent\n- [ ] Call Sam\n",
            "- [ ] Call Sam\n",
            "- [ ] Pay rent\n- [x] Call Sam\n",
            "- [x] Call Sam\n",
        ),
        (
            "- Call Sam.\n\n- Old task\n",
            "- Call Sam. Ask about the boiler.\n\n- Old task\n",
            "- Buy paint.\n- Call Sam.\n\n",
            "- Buy paint.\n- Call Sam. Ask about the boiler.\n\n",
        ),
        (
            "# Shopping\n- eggs\n",
            "# Groceries\n- eggs\n",
            "Updated today.\n# Shopping\n- eggs\n",
            "Updated today.\n# Groceries\n- eggs\n",
        ),
        (
            "- [ ] Call Sam\n",
            "- [x] Call Sam\n",
            "## Today\n- [ ] Call Sam\n",
            "## Today\n- [x] Call Sam\n",
        ),
        (
            "- Call Sam\n",
            "- Phone Sam\n",
            "- Buy paint\n- Call Sam\n",
            "- Buy paint\n- Phone Sam\n",
        ),
    ] {
        assert_eq!(merged(base, ours, theirs), both);
    }
}

/// One side adds something above a task or paragraph and rewords it too. The
/// other side's edit goes with the old text, not with what is first.
#[test]
fn an_edit_follows_a_reworded_block_past_what_was_added_above_it() {
    for (base, ours, theirs, both) in [
        (
            "- [ ] Call Sam about the keys\n\n- [ ] Pay rent\n",
            "- [x] Call Sam about the keys\n\n- [ ] Pay rent\n",
            "- [ ] Urgent\n\n- [ ] Call Sam about the door keys\n\n- [ ] Pay rent\n",
            "- [ ] Urgent\n\n- [x] Call Sam about the door keys\n\n- [ ] Pay rent\n",
        ),
        (
            "- [ ] Call Sam about the keys\n- [ ] Pay rent\n",
            "- [x] Call Sam about the keys\n- [ ] Pay rent\n",
            "- [ ] Email Bob\n- [ ] Call Sam about the door keys\n- [ ] Pay rent\n",
            "- [ ] Email Bob\n- [x] Call Sam about the door keys\n- [ ] Pay rent\n",
        ),
        (
            "- [ ] Call Sam\n\n- [ ] Pay rent\n",
            "- [x] Call Sam\n\n- [ ] Pay rent\n",
            "- [ ] Buy milk\n\n- [ ] Call Sam today\n\n- [ ] Pay rent\n",
            "- [ ] Buy milk\n\n- [x] Call Sam today\n\n- [ ] Pay rent\n",
        ),
        (
            "Status: open. Call Sam about the keys.\n\nEnd.\n",
            "Status: done. Call Sam about the keys.\n\nEnd.\n",
            "Buy milk.\n\nStatus: open. Call Sam about the door keys.\n\nEnd.\n",
            "Buy milk.\n\nStatus: done. Call Sam about the door keys.\n\nEnd.\n",
        ),
        (
            "- Buy milk.\n\n- Call Sam.\n",
            "# Today\n\n- Buy milk and eggs.\n\n- [x] Call Sam.\n- Sleep.\n",
            "- Buy milk.\n\n- Pay rent.\n\n- Call Sam.\n",
            "# Today\n\n- Buy milk and eggs.\n\n- Pay rent.\n\n- [x] Call Sam.\n- Sleep.\n",
        ),
        (
            "A.\n\nB.\n\nC.\n",
            "A.\n\nB.\n\nNew.\n\nC.\n",
            "A one.\n\nX.\n\nB two.\n\nC.\n",
            "A one.\n\nX.\n\nB two.\n\nNew.\n\nC.\n",
        ),
        (
            "Intro.\n\nCall Sam about the keys.\n\nEnd.\n",
            "Intro.\n\nCall Sam about the keys. Done.\n\nEnd.\n",
            "Intro.\n\nBuy milk and eggs.\n\nCall Sam about the keys today.\n\nEnd.\n",
            "Intro.\n\nBuy milk and eggs.\n\nCall Sam about the keys today. Done.\n\nEnd.\n",
        ),
        (
            "- Draft plan. Book room today.\n",
            "- Book room today.\n- Send invites today.\n",
            "- Draft plan. Book room today. Ask Sam.\n",
            "- Book room today. Ask Sam.\n- Send invites today.\n",
        ),
        (
            "- Call Sam. Book the room.\n- End.\n",
            "- Call Sam. Book the room. Ask about keys.\n- End.\n",
            "- Book the room.\n- Order the food now.\n- End.\n",
            "- Book the room. Ask about keys.\n- Order the food now.\n- End.\n",
        ),
    ] {
        assert_eq!(merged(base, ours, theirs), both);
    }
}

#[test]
fn an_edit_in_a_block_that_became_two_or_another_one_clashes() {
    for (base, ours, theirs) in [
        (
            "- [ ] Call Sam\n",
            "- [x] Call Sam\n",
            "- [ ] Call Bob\n- [ ] Phone Sam\n",
        ),
        ("- [ ] Call Sam\n", "- [x] Call Sam\n", "- [ ] Buy milk\n"),
        ("- [x] Call Sam\n", "- [ ] Call Sam\n", "- [x] Buy milk\n"),
        ("1. Call Sam\n", "1. Call Sam today\n", "1. Buy milk\n"),
        (
            "- [ ] Book the room\n",
            "- [x] Book the room\n",
            "- [ ] Order the food\n",
        ),
        (
            "- Call Sam\n",
            "- Call Sam\n  - about the keys\n",
            "- Email Bob\n",
        ),
        (
            "Call Sam. Book the room.\nEnd.\n",
            "Call Sam. Book the room. Ask about keys.\nEnd.\n",
            "Book the room.\nOrder the food now.\nEnd.\n",
        ),
    ] {
        clashes(Some(base), ours, theirs);
    }
}

/// A word that changed place matters only to edits at or between the two places.
#[test]
fn an_edit_away_from_a_word_that_changed_place_merges() {
    for (base, ours, theirs, both) in [
        (
            "- [ ] Call Sam today\n- [ ] Pay rent\n",
            "- [x] Call Sam today\n- [ ] Pay rent\n",
            "- [ ] Call Sam\n- [ ] Pay rent today\n",
            "- [x] Call Sam\n- [ ] Pay rent today\n",
        ),
        (
            "- [ ] Call Sam today\n- [ ] Pay rent\n- [ ] Buy milk\n- [ ] Water plants\n",
            "- [x] Call Sam today\n- [ ] Pay rent\n- [ ] Buy milk\n- [ ] Water plants\n",
            "- [ ] Call Sam\n- [ ] Pay rent\n- [ ] Buy milk\n- [ ] Water plants today\n",
            "- [x] Call Sam\n- [ ] Pay rent\n- [ ] Buy milk\n- [ ] Water plants today\n",
        ),
        (
            "- [ ] Call Sam and Bob\n",
            "- [x] Call Sam and Bob\n",
            "- [ ] Call Bob and Sam\n",
            "- [x] Call Bob and Sam\n",
        ),
        (
            "We only ship on Fridays. Orders close at noon.\n",
            "We ship only on Fridays. Orders close at noon.\n",
            "We only ship on Fridays. Orders close at 10:00.\n",
            "We ship only on Fridays. Orders close at 10:00.\n",
        ),
    ] {
        assert_eq!(merged(base, ours, theirs), both);
    }
}

#[test]
fn a_task_cut_short_keeps_its_tick() {
    assert_eq!(
        merged(
            "- [ ] Call Sam about the keys. He said the door sticks and the lock is old.\n",
            "- [x] Call Sam about the keys. He said the door sticks and the lock is old.\n",
            "- [ ] Call Sam about the keys.\n",
        ),
        "- [x] Call Sam about the keys.\n"
    );
}

/// One old block against many new ones, and long blocks that share most
/// of their words.
#[test]
fn large_blocks_are_matched_quickly() {
    let line = |i: usize| {
        let words: Vec<_> = (0..10).map(|n| format!("w{}", i * 10 + n)).collect();
        words.join(" ") + "\n"
    };
    let base: String = (0..2_000).map(line).collect();
    let ours: String = (0..2_000).map(|i| format!("- {}", line(i))).collect();
    let item = |i: usize, first: &str| {
        let words: Vec<_> = (0..2_000)
            .map(|n| format!("w{}", (n * 7 + i) % 3_000))
            .collect();
        format!("- {first} {}\n", words.join(" "))
    };
    let long: String = (0..100).map(|i| item(i, "old")).collect();
    let changed: String = (0..100).map(|i| item(i, "new")).collect();
    let start = std::time::Instant::now();
    for (base, ours) in [(base, ours), (long, changed)] {
        let theirs = base.clone() + "- One more.\n";
        let _ = merge_notes(Some(&base), &ours, &theirs, &rules());
    }
    let took = start.elapsed();
    assert!(took.as_secs() < 30, "two merges took {took:?}");
}

/// A long rewritten part and many clashes elsewhere: the time must not grow
/// with the two multiplied.
#[test]
fn a_long_note_with_many_clashes_is_quick() {
    use std::fmt::Write as _;

    let (mut base, mut ours, mut theirs) = (String::new(), String::new(), String::new());
    for i in 0..2_000 {
        let _ = writeln!(base, "Line {i} of the old log, with some words.");
        let _ = writeln!(ours, "Entry {} of a new log, and others here.", i * 7);
        let _ = writeln!(theirs, "Line {i} of the old log, with some words.");
    }
    for i in 0..500 {
        let _ = write!(base, "\nTask {i} costs 100 euros.\n\nKept {i}.\n");
        let _ = write!(ours, "\nTask {i} costs 150 euros.\n\nKept {i}.\n");
        let _ = write!(theirs, "\nTask {i} costs 200 euros.\n\nKept {i}.\n");
    }
    let start = std::time::Instant::now();
    assert_eq!(clashes(Some(&base), &ours, &theirs).len(), 500);
    let took = start.elapsed();
    assert!(took.as_secs() < 30, "two merges took {took:?}");
}

#[test]
fn text_added_at_one_place_clashes_beside_another_edit_too() {
    for (base, ours, theirs) in [
        (
            "Intro.\n",
            "Intro.\n\nPara A here.\n",
            "Intro text.\n\nPara B there.\n",
        ),
        ("Intro\n", "Intro\n\n- a\n", "Intro text\n\n# B\n"),
        (
            "Intro.\n\n",
            "Intro.\n\nPara A here.\n\n",
            "Intro text.\n\nPara B there.\n\n",
        ),
        (
            "Intro.\n\n\nNext.\n",
            "Intro.\n\n\nPara A here.\n\n\nNext.\n",
            "Intro text.\n\n\nPara B there.\n\n\nNext.\n",
        ),
        (
            "- Call Sam. Today.\n\n",
            "\n- Buy paint. White.\n",
            "- Call Sam. Today. Ask about the boiler.\n\n",
        ),
    ] {
        clashes(Some(base), ours, theirs);
    }
}

#[test]
fn marks_that_belong_to_a_word_do_not_keep_edits_apart() {
    for (base, ours, theirs) in [
        (
            "Pay **100** dollars",
            "Pay **150** dollars",
            "Pay **100** euros",
        ),
        ("Pay *100* dollars", "Pay *150* dollars", "Pay *100* euros"),
        (
            "Pay \"100\" dollars",
            "Pay \"150\" dollars",
            "Pay \"100\" euros",
        ),
        ("Pay (100) dollars", "Pay (150) dollars", "Pay (100) euros"),
        (
            "Pay [100](a.md) dollars",
            "Pay [150](a.md) dollars",
            "Pay [100](a.md) euros",
        ),
        (
            "> Pay 100\n> dollars now",
            "> Pay 150\n> dollars now",
            "> Pay 100\n> euros now",
        ),
        (
            "Meet on May 5, 2026",
            "Meet on May 6, 2026",
            "Meet on May 5, 2027",
        ),
        (
            "Call +1 (555) 123-4567",
            "Call +1 (666) 123-4567",
            "Call +1 (555) 999-4567",
        ),
        (
            "Tagged #home today",
            "Tagged #work today",
            "Filed #home today",
        ),
    ] {
        assert_eq!(
            clash(base, ours, theirs).reason,
            Reason::BothChanged,
            "{base:?}"
        );
    }
}

#[test]
fn marks_that_end_a_part_and_new_blocks_keep_edits_apart() {
    for (base, ours, theirs, both) in [
        (
            "Pay 100, then go.",
            "Pay 150, then go.",
            "Pay 100, now go.",
            "Pay 150, now go.",
        ),
        ("Q3, Q4", "Q2, Q4", "Q3, Q5", "Q2, Q5"),
        (
            "Some text\n> quoted words",
            "Some prose\n> quoted words",
            "Some text\n> cited words",
            "Some prose\n> cited words",
        ),
        ("| a | b |", "| x | b |", "| a | y |", "| x | y |"),
        (
            "- [ ] Call Sam",
            "- [x] Call Sam",
            "- [ ] Phone Sam",
            "- [x] Phone Sam",
        ),
        (
            "- one\n- two\n",
            "- 1\n- two\n",
            "- one\n* two\n",
            "- 1\n* two\n",
        ),
        (
            "> - one\n> - two",
            "> - 1\n> - two",
            "> - one\n> - 2",
            "> - 1\n> - 2",
        ),
        (
            "- one\n",
            "- 1\n",
            "- one\n- two\n- three\n",
            "- 1\n- two\n- three\n",
        ),
    ] {
        assert_eq!(merged(base, ours, theirs), both);
    }
}

#[test]
fn a_deleted_and_an_edited_paragraph_clash() {
    let clash = clash(
        "Top\n\nOld words here.\n\nEnd\n",
        "Top\n\nEnd\n",
        "Top\n\nOld words there.\n\nEnd\n",
    );
    assert_eq!(clash.reason, Reason::RemovedAndChanged);
    assert_eq!(clash.theirs.unwrap().line, 3);
}

// The body.

#[test]
fn words_side_by_side_clash() {
    // Each edit is fine alone. Together they would say "150 euros".
    assert_eq!(
        clash("Pay 100 dollars\n", "Pay 150 dollars\n", "Pay 100 euros\n").reason,
        Reason::BothChanged
    );
    // The same across a line break inside a paragraph.
    clash(
        "Pay 100\ndollars now\n",
        "Pay 150\ndollars now\n",
        "Pay 100\neuros now\n",
    );
}

#[test]
fn a_number_a_date_and_a_link_are_one_piece() {
    clash(
        "Costs 10.50 now\n",
        "Costs 11.50 now\n",
        "Costs 10.75 now\n",
    );
    clash(
        "On 2026-12-26 at\n",
        "On 2027-12-26 at\n",
        "On 2026-12-27 at\n",
    );
    clash(
        "See [[Old note|a]] x\n",
        "See [[New note|a]] x\n",
        "See [[Old note|b]] x\n",
    );
    clash("[a](x/y.md) b\n", "[a](z/y.md) b\n", "[a](x/w.md) b\n");
    clash(
        "https://a.org/x?y=1 b\n",
        "https://b.org/x?y=1 b\n",
        "https://a.org/x?y=2 b\n",
    );
}

#[test]
fn text_added_at_one_place_by_both_clashes() {
    let clash = clash("- a\n", "- a\n- b\n", "- a\n- c\n");
    assert_eq!(clash.reason, Reason::BothAdded);
    assert_eq!(clash.ours.unwrap().text, "- b\n");
    // Also with no line break at the end.
    clashes(Some("- a"), "- a\n- b", "- a\n- c");
}

#[test]
fn an_item_changed_and_one_added_below_merge() {
    assert_eq!(merged("- a b\n", "- a x\n", "- a b\n- c\n"), "- a x\n- c\n");
}

#[test]
fn text_moved_by_one_and_edited_by_the_other_clashes() {
    let clash = clash(
        "Alpha one.\n\nBeta two.\n\nGamma three.\n",
        "Beta two.\n\nGamma three.\n\nAlpha one.\n",
        "Alpha 1.\n\nBeta two.\n\nGamma three.\n",
    );
    assert_eq!(clash.reason, Reason::RemovedAndChanged);
}

#[test]
fn the_same_text_added_in_two_places_clashes() {
    let clash = clash(
        "a\n\nb\n\nc\n",
        "a\n\nNew thought.\n\nb\n\nc\n",
        "a\n\nb\n\nc\n\nNew thought.\n",
    );
    assert_eq!(clash.reason, Reason::RepeatedText);
    assert_eq!(clash.ours.unwrap().line, 3);
    assert_eq!(clash.theirs.unwrap().line, 7);
}

#[test]
fn code_merges_by_lines_only() {
    clash(
        "```\nlet a = f(b, c);\n```\n",
        "```\nlet x = f(b, c);\n```\n",
        "```\nlet a = f(b, d);\n```\n",
    );
    assert_eq!(
        merged(
            "```\na\nb\nc\n```\n",
            "```\nx\nb\nc\n```\n",
            "```\na\nb\ny\n```\n"
        ),
        "```\nx\nb\ny\n```\n"
    );
}

#[test]
fn a_fence_that_two_edits_leave_open_clashes() {
    // Ours drops the block, theirs moves its end.
    let base = "a\n\n```\ncode\n```\n\nb\n\nc\n";
    let ours = "a\n\ncode\n\nb\n\nc\n";
    let theirs = "a\n\n```\ncode\n\nb\n```\n\nc\n";
    assert!(!clashes(Some(base), ours, theirs).is_empty());
}

#[test]
fn a_table_takes_a_cell_and_a_column() {
    assert_eq!(
        merged("| a | b |\n", "| x | b |\n", "| a | b | c |\n"),
        "| x | b | c |\n"
    );
}

// Front matter.

#[test]
fn fields_side_by_side_merge() {
    assert_eq!(
        merged(
            "---\na: 1\nb: 2\n---\n",
            "---\na: 10\nb: 2\n---\n",
            "---\na: 1\nb: 20\n---\n"
        ),
        "---\na: 10\nb: 20\n---\n"
    );
}

#[test]
fn comments_quotes_and_order_stay() {
    assert_eq!(
        merged(
            "---\n# About\nb: 'x'   # keep\na: \"1\"\n---\nText\n",
            "---\n# About\nb: 'y'   # keep\na: \"1\"\n---\nText\n",
            "---\n# About\nb: 'x'   # keep\na: \"2\"\n---\nText\n",
        ),
        "---\n# About\nb: 'y'   # keep\na: \"2\"\n---\nText\n"
    );
}

#[test]
fn a_changed_comment_beside_a_changed_value_stays() {
    assert_eq!(
        merged(
            "---\nstatus: draft # todo\n---\n",
            "---\nstatus: done # todo\n---\n",
            "---\nstatus: draft # ask Sam\n---\n",
        ),
        "---\nstatus: done # ask Sam\n---\n"
    );
}

#[test]
fn a_comment_with_no_clear_place_clashes() {
    let clash = clash(
        "---\na: 1 # one\n---\n",
        "---\na: 1 # uno\n---\n",
        "---\na: 1 # eins\n---\n",
    );
    assert_eq!(clash.reason, Reason::FrontMatterText);
    assert_eq!(clash.place, Place::FrontMatter);
}

#[test]
fn tags_added_by_both_are_all_kept() {
    let text = merged(
        "---\ntags: [a, b]\n---\n",
        "---\ntags: [a, b, c]\n---\n",
        "---\ntags: [b, d]\n---\n",
    );
    assert_eq!(text, "---\ntags: [b, c, d]\n---\n");
}

#[test]
fn a_list_keeps_the_comments_beside_its_items() {
    let text = merged(
        "---\ntags:\n  - a # first\n  - b\n---\n",
        "---\ntags:\n  - a # first\n  - b\n  - c\n---\n",
        "---\ntags:\n  - a # first\n  - b\n  - d\n---\n",
    );
    assert_eq!(
        text,
        "---\ntags:\n  - a # first\n  - b\n  - c\n  - d\n---\n"
    );
}

#[test]
fn a_field_added_by_each_merges() {
    let text = merged(
        "---\na: 1\n---\n",
        "---\na: 1\nb: 2\n---\n",
        "---\na: 1\nc: 3\n---\n",
    );
    assert_eq!(text, "---\na: 1\nb: 2\nc: 3\n---\n");
}

#[test]
fn front_matter_added_by_both_merges_by_key() {
    let text = merged("Text\n", "---\na: 1\n---\nText\n", "---\nb: 2\n---\nText\n");
    assert_eq!(text, "---\na: 1\nb: 2\n---\nText\n");
}

#[test]
fn a_removed_field_that_the_other_changed_clashes() {
    let clash = clash(
        "---\na: 1\nb: 2\n---\n",
        "---\nb: 2\n---\n",
        "---\na: 5\nb: 2\n---\n",
    );
    assert_eq!(clash.reason, Reason::RemovedAndChanged);
    assert_eq!(clash.ours, None);
}

#[test]
fn removed_front_matter_that_the_other_changed_clashes() {
    let clash = clash("---\na: 1\n---\nx\n", "x\n", "---\na: 2\n---\nx\n");
    assert_eq!(clash.reason, Reason::RemovedAndChanged);
    assert_eq!(clash.place, Place::FrontMatter);
}

#[test]
fn front_matter_that_cannot_be_read_clashes_only_when_both_changed_it() {
    let broken = "---\na: [1\n---\nx\n";
    let clash = clash("---\na: 1\n---\nx\n", broken, "---\na: 2\n---\nx\n");
    assert_eq!(clash.reason, Reason::UnreadableFrontMatter);
    assert_eq!(
        merged("---\na: 1\n---\nx\n", broken, "---\na: 1\n---\ny\n"),
        "---\na: [1\n---\ny\n"
    );
}

#[test]
fn one_name_in_two_cases_clashes() {
    assert_eq!(
        clashes(
            Some("---\na: 1\n---\n"),
            "---\na: 1\nTags: [x]\n---\n",
            "---\na: 1\ntags: [y]\n---\n"
        )
        .iter()
        .map(|c| c.place.clone())
        .collect::<Vec<_>>(),
        [Place::Field("Tags".into()), Place::Field("tags".into())]
    );
}

#[test]
fn a_rule_can_take_the_later_date() {
    let rules = FieldRules::default().with("updated", FieldRule::Largest);
    let note = |date: &str| format!("---\nupdated: {date}\n---\n");
    let (base, ours, theirs) = (note("2026-12-01"), note("2026-12-26"), note("2026-12-20"));
    let Outcome::Merged(merged) = merge_notes(Some(&base), &ours, &theirs, &rules) else {
        panic!("the rule settles this");
    };
    assert_eq!(merged.text, ours);
}

// Bytes nobody edited.

#[test]
fn a_bom_and_windows_line_endings_stay() {
    assert_eq!(
        merged(
            "\u{feff}---\r\na: 1\r\nb: 2\r\n---\r\none\r\ntwo\r\n",
            "\u{feff}---\r\na: 9\r\nb: 2\r\n---\r\none\r\ntwo\r\n",
            "\u{feff}---\r\na: 1\r\nb: 2\r\nc: 3\r\n---\r\none\r\nTWO\r\n",
        ),
        "\u{feff}---\r\na: 9\r\nb: 2\r\nc: 3\r\n---\r\none\r\nTWO\r\n"
    );
}

#[test]
fn rewritten_line_endings_do_not_clash_with_an_edit() {
    assert_eq!(
        merged("one\ntwo\n", "one\r\ntwo\r\n", "one\nTWO\n"),
        "one\r\nTWO\r\n"
    );
    assert_eq!(
        merged("one\r\ntwo\r\n", "one\ntwo\n", "one\r\nTWO\r\n"),
        "one\nTWO\n"
    );
}

#[test]
fn mixed_line_endings_stay_where_they_are() {
    assert_eq!(
        merged("a\r\nb\nc\r\nd\n", "A\r\nb\nc\r\nd\n", "a\r\nb\nc\r\nD\n"),
        "A\r\nb\nc\r\nD\n"
    );
}

#[test]
fn a_missing_last_line_break_stays_missing() {
    assert_eq!(merged("a\nb\nc", "A\nb\nc", "a\nb\nC"), "A\nb\nC");
    assert_eq!(
        merged("---\na: 1\n---", "---\na: 2\n---", "---\na: 1\n---\nText"),
        "---\na: 2\n---\nText"
    );
}

#[test]
fn an_emptied_block_and_an_unclosed_one_work() {
    assert_eq!(
        merged(
            "---\na: 1\n---\nx\n",
            "---\n---\nx\n",
            "---\na: 1\n---\ny\n"
        ),
        "---\n---\ny\n"
    );
    assert_eq!(
        merged(
            "---\na: 1\nx\ny\nz\n",
            "---\na: 2\nx\ny\nz\n",
            "---\na: 1\nx\ny\nZ\n"
        ),
        "---\na: 2\nx\ny\nZ\n"
    );
}

// No base, and one side only.

#[test]
fn one_side_only_is_taken_as_it_is() {
    let source = |base, ours, theirs| match merge_notes(Some(base), ours, theirs, &rules()) {
        Outcome::Merged(merged) => {
            assert!(merged.changes.is_empty());
            (merged.source, merged.text)
        }
        other => panic!("{other:?}"),
    };
    assert_eq!(source("a", "a", "b"), (Source::Theirs, "b".into()));
    assert_eq!(source("a", "b", "a"), (Source::Ours, "b".into()));
    assert_eq!(source("a", "b", "b"), (Source::Same, "b".into()));
}

#[test]
fn a_daily_note_made_on_two_devices() {
    let same = merge_notes(None, "# Saturday\n", "# Saturday\n", &rules());
    assert!(matches!(same, Outcome::Merged(m) if m.source == Source::Same));

    let clash = clashes(None, "# Saturday\n- ran\n", "# Saturday\n- read\n").remove(0);
    assert_eq!((clash.reason, clash.place), (Reason::NoBase, Place::Note));
    assert_eq!(clash.base, None);
    assert_eq!(clash.ours.unwrap().text, "# Saturday\n- ran\n");
}

// The trace.

#[test]
fn a_merge_says_what_came_from_where() {
    let found = changes(
        "---\nstatus: draft\ntags: [a]\n---\nOne two three four.\n\nOld\n",
        "---\nstatus: done\ntags: [a, b]\n---\nOne 2 three four.\n\nOld\n",
        "---\nstatus: draft\ntags: [a, c]\n---\nOne two three 4.\n\nNew\n",
    );
    let brief: Vec<(Side, usize, &str, &str)> = found
        .iter()
        .map(|c| (c.side, c.line, c.before.as_str(), c.after.as_str()))
        .collect();
    assert_eq!(
        brief,
        [
            (Side::Ours, 2, "status: draft", "status: done"),
            (Side::Both, 3, "tags: [a]", "tags: [a, b, c]"),
            (Side::Ours, 5, "two", "2"),
            (Side::Theirs, 5, "four", "4"),
            (Side::Theirs, 7, "Old\n", "New\n"),
        ]
    );
}

#[test]
fn every_clash_is_reported() {
    let found = clashes(
        Some("---\na: 1\nb: 1\n---\nx\n\ny\n"),
        "---\na: 2\nb: 2\n---\nx1\n\ny1\n",
        "---\na: 3\nb: 3\n---\nx2\n\ny2\n",
    );
    let lines: Vec<usize> = found
        .iter()
        .map(|c| c.ours.as_ref().unwrap().line)
        .collect();
    assert_eq!(lines, [2, 3, 5, 7]);
}
