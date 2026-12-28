//! L0 — containment: does a set of patterns hold every path another pattern
//! matches, and if not, what is one path it misses?
//!
//! [`missed_path`] runs the inner pattern and all the outer ones over the same
//! path at once. A search state is the set of NFA states that are live after the
//! path so far (a subset construction), so it knows what no outer pattern can
//! match, which the pairwise search in `product` cannot. It stops at the first
//! path the inner pattern accepts and no outer one does.
//!
//! There are too many segments to try each, so [`Profiler`] sorts them by which
//! segment globs accept them, and the search takes one segment of each kind. It
//! finds the kinds the same way one level down: over characters, with one
//! character for each group that every live edge treats alike
//! ([`representatives`]).
//!
//! The answer is exact, and the cost can grow exponentially with the patterns.
//! [`Budget`] counts the work and stops a search that takes too much. The
//! TypeScript peer counts the same work, so both refuse the same patterns.
//!
//! Which witness comes back is part of the contract with that peer too. It
//! depends only on the order of [`representatives`] and on the two breadth-first
//! searches, since a state is a sorted set.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;

use super::automaton::{CharEdge, CharPred, FALLBACK, GLOB_SPECIAL, SegmentMatcher, test_char};
use super::product::SeqNfa;
use crate::{Error, Options};

/// The most work one inner pattern may take, in edges tested plus NFA states
/// reached.
const MAX_WORK: usize = 5_000_000;

/// Counts the work of one [`missed_path`] call.
struct Budget {
    left: usize,
}

impl Budget {
    fn new() -> Self {
        Self { left: MAX_WORK }
    }

    fn spend(&mut self, work: usize) -> Result<(), Error> {
        self.left = self
            .left
            .checked_sub(work)
            .ok_or(Error::PatternTooComplex)?;
        Ok(())
    }
}

// --- Characters -------------------------------------------------------------

const DOT: u32 = '.' as u32;
const SLASH: u32 = '/' as u32;

/// Add the code points where a predicate's answer can change to `cuts`.
fn add_cuts(pred: &CharPred, ci: bool, cuts: &mut BTreeSet<u32>) {
    let mut add = |lo: char, hi: char| {
        if lo > hi {
            return; // a reversed range matches nothing
        }
        let mut range = |lo: u32, hi: u32| {
            cuts.insert(lo);
            cuts.insert(hi + 1);
        };
        range(lo as u32, hi as u32);
        if !ci {
            return;
        }
        // A-Z also matches a-z, and a-z also matches A-Z.
        for (first, last) in [('A', 'Z'), ('a', 'z')] {
            let (l, h) = (lo.max(first), hi.min(last));
            if l <= h {
                let swap = |c: char| (c as u32) ^ 0x20;
                range(swap(l), swap(h));
            }
        }
    };
    match pred {
        CharPred::Any { .. } => {}
        CharPred::Lit { ch } => add(*ch, *ch),
        CharPred::Class { ranges, .. } => {
            for r in ranges {
                add(r.lo, r.hi);
            }
        }
    }
}

/// The character to stand for `lo` to `hi`, with its rank: the lower, the more
/// readable. `None` for the surrogates, which are not characters.
fn pick(lo: u32, hi: u32) -> Option<(u32, char)> {
    let first = char::from_u32(lo)?;
    if let Some((rank, c)) = (0..)
        .zip(FALLBACK.chars())
        .find(|(_, c)| (lo..=hi).contains(&(*c as u32)))
    {
        return Some((rank, c));
    }
    let plain = |c: &char| !('\u{7f}'..='\u{a0}').contains(c) && !GLOB_SPECIAL.contains(c);
    let readable = (lo.max(0x21)..=hi).filter_map(char::from_u32).find(plain);
    Some(match readable {
        Some(c) => (0x100 + c as u32, c),
        None => (0x20_0000 + lo, first),
    })
}

/// One character for each group of characters that all of `preds` answer alike,
/// the most readable first. `/` is left out, since no segment holds one, and `.`
/// is a group of its own, for the leading-dot rule.
fn representatives<'a>(preds: impl Iterator<Item = &'a CharPred>, ci: bool) -> Vec<char> {
    // No group spans the surrogates, so `pick` can refuse them as a whole.
    let mut cuts = BTreeSet::from([0, DOT, SLASH, SLASH + 1, 0xD800, 0xE000]);
    for p in preds {
        add_cuts(p, ci, &mut cuts);
    }
    let end = char::MAX as u32 + 1;
    cuts.insert(end);
    let starts: Vec<u32> = cuts.into_iter().collect();
    let mut picks: Vec<(u32, char)> = starts
        .windows(2)
        .filter(|w| w[0] != SLASH)
        .filter_map(|w| pick(w[0], w[1] - 1))
        .collect();
    picks.sort_unstable();
    picks.into_iter().map(|(_, c)| c).collect()
}

// --- Segments ---------------------------------------------------------------

/// A kind of segment: which globs accept it, and one such segment.
struct Profile {
    accepted: HashSet<String>,
    segment: String,
}

fn sorted(states: impl IntoIterator<Item = usize>) -> Vec<usize> {
    let mut out: Vec<usize> = states.into_iter().collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// Each distinct matcher, by its glob's text, in first-seen order.
fn distinct<'a>(matchers: &[&'a SegmentMatcher]) -> Vec<&'a SegmentMatcher> {
    let mut seen = HashSet::new();
    matchers
        .iter()
        .copied()
        .filter(|m| seen.insert(m.glob.as_str()))
        .collect()
}

/// The inner and the outer globs of one question to the [`Profiler`].
type Asked = (Vec<String>, Vec<String>);

/// The state before one in the search's queue, by its place there, and the
/// character between them. The first state has none.
type Reached = Option<(usize, char)>;

/// Finds the kinds of segment that a set of segment globs tells apart.
struct Profiler {
    ci: bool,
    budget: Budget,
    memo: HashMap<Asked, Rc<Vec<Profile>>>,
}

impl Profiler {
    /// One profile for each set of globs that some segment is accepted by, when
    /// an `inner` glob is in the set. The segment is the shortest of its kind,
    /// and is empty only when no other segment is of that kind.
    fn profiles(
        &mut self,
        inner: &[&SegmentMatcher],
        outer: &[&SegmentMatcher],
    ) -> Result<Rc<Vec<Profile>>, Error> {
        let inner = distinct(inner);
        let mut outer = distinct(outer);
        outer.retain(|o| inner.iter().all(|i| i.glob != o.glob));
        let texts = |ms: &[&SegmentMatcher]| ms.iter().map(|m| m.glob.clone()).collect();
        let key = (texts(&inner), texts(&outer));
        if let Some(hit) = self.memo.get(&key) {
            return Ok(Rc::clone(hit));
        }
        let globs: Vec<&SegmentMatcher> = inner.iter().chain(&outer).copied().collect();
        let found = Rc::new(self.search(&globs, inner.len())?);
        self.memo.insert(key, Rc::clone(&found));
        Ok(found)
    }

    /// The search behind [`Profiler::profiles`]. The first `inner_count` of
    /// `globs` are the inner ones.
    fn search(
        &mut self,
        globs: &[&SegmentMatcher],
        inner_count: usize,
    ) -> Result<Vec<Profile>, Error> {
        // The globs' states get one numbering: glob `g`'s state `s` is
        // `offsets[g] + s`.
        let mut offsets: Vec<usize> = Vec::with_capacity(globs.len());
        let mut owner: Vec<usize> = Vec::new();
        for (g, m) in globs.iter().enumerate() {
            offsets.push(owner.len());
            owner.resize(owner.len() + m.char_out.len(), g);
        }
        let closure = |g: usize, s: usize| globs[g].closures[s].iter().map(move |&t| (g, t));
        let number = |(g, s): (usize, usize)| offsets[g] + s;
        let accepting = |state: usize| {
            let g = owner[state];
            (state == offsets[g] + globs[g].accept).then_some(g)
        };

        let start = sorted((0..globs.len()).flat_map(|g| closure(g, globs[g].start).map(number)));
        let mut visited: HashSet<Vec<usize>> = HashSet::from([start.clone()]);
        let mut queue: Vec<(Vec<usize>, Reached)> = vec![(start.clone(), None)];
        let mut seen: HashSet<Vec<usize>> = HashSet::new();
        let mut found: Vec<Profile> = Vec::new();
        let mut record = |live: &[usize], segment: &dyn Fn() -> String| {
            let accepted: Vec<usize> = live.iter().filter_map(|&s| accepting(s)).collect();
            if accepted.first().is_some_and(|&g| g < inner_count) && seen.insert(accepted.clone()) {
                found.push(Profile {
                    accepted: accepted.iter().map(|&g| globs[g].glob.clone()).collect(),
                    segment: segment(),
                });
            }
        };

        let mut head = 0;
        while let Some((live, from)) = queue.get(head) {
            let at_start = from.is_none();
            if !at_start {
                record(live, &|| {
                    let mut text = Vec::new();
                    let mut at = *from;
                    while let Some((prev, ch)) = at {
                        text.push(ch);
                        at = queue[prev].1;
                    }
                    text.iter().rev().collect()
                });
            }
            let mut reached = Vec::new();
            let out: Vec<(usize, &CharEdge)> = live
                .iter()
                .flat_map(|&s| {
                    let g = owner[s];
                    globs[g].char_out[s - offsets[g]]
                        .iter()
                        .map(move |e| (g, e))
                })
                .collect();
            // `live` is sorted, so the inner globs' edges come first.
            let inner_out = out.iter().take_while(|(g, _)| *g < inner_count).count();
            let ci = self.ci;
            let takes = |e: &CharEdge, ch: char| {
                !(at_start && ch == '.' && !e.dot_at_start) && test_char(&e.pred, ch, ci)
            };
            for ch in representatives(out.iter().map(|(_, e)| &e.pred), self.ci) {
                // With no inner glob left, no longer segment is of interest.
                self.budget.spend(inner_out)?;
                if !out[..inner_out].iter().any(|(_, e)| takes(e, ch)) {
                    continue;
                }
                self.budget.spend(out.len())?;
                let mut next = Vec::new();
                for (g, e) in out.iter().filter(|(_, e)| takes(e, ch)) {
                    self.budget.spend(globs[*g].closures[e.to].len())?;
                    next.extend(closure(*g, e.to).map(number));
                }
                let next = sorted(next);
                if visited.contains(&next) {
                    continue;
                }
                visited.insert(next.clone());
                reached.push((next, Some((head, ch))));
            }
            queue.extend(reached);
            head += 1;
        }
        // Last, so another segment of the same kind is preferred.
        record(&start, &String::new);
        Ok(found)
    }
}

// --- Paths ------------------------------------------------------------------

/// A search state: the live NFA states, and how the path to them was made.
struct Node {
    live: Vec<usize>,
    /// The node before this one, and the segment taken from it.
    from: Option<(usize, String)>,
}

/// The shortest path `inner` matches and none of `outers` does, or `None` when
/// every path `inner` matches is matched by one of them. It has at least
/// one segment, since [`crate::parse`] reads no string as `[]`, so the answer
/// agrees with the crate root's `matches`.
///
/// # Errors
///
/// [`Error::PatternTooComplex`] when the search takes too much work.
pub(crate) fn missed_path(
    outers: &[SeqNfa],
    inner: &SeqNfa,
    opts: &Options,
) -> Result<Option<Vec<String>>, Error> {
    // The patterns' states get one numbering, the inner pattern's first.
    let nfas: Vec<&SeqNfa> = std::iter::once(inner).chain(outers).collect();
    let mut offsets: Vec<usize> = Vec::with_capacity(nfas.len());
    let mut owner: Vec<usize> = Vec::new();
    for (n, nfa) in nfas.iter().enumerate() {
        offsets.push(owner.len());
        owner.resize(owner.len() + nfa.eps.len(), n);
    }
    let inner_states = inner.eps.len();
    let closure = |n: usize, s: usize| {
        let offset = offsets[n];
        nfas[n].closures[s].iter().map(move |&t| offset + t)
    };

    let mut profiler = Profiler {
        ci: opts.case_insensitive,
        budget: Budget::new(),
        memo: HashMap::new(),
    };
    let mut nodes = vec![Node {
        live: sorted((0..nfas.len()).flat_map(|n| closure(n, nfas[n].start))),
        from: None,
    }];
    // Without the first node: the same states after a segment are a path, and may
    // accept.
    let mut visited: HashSet<Vec<usize>> = HashSet::new();
    let mut head = 0;
    while let Some(node) = nodes.get(head) {
        let accepts = |s: &&usize| nfas[owner[**s]].accept[**s - offsets[owner[**s]]];
        // `live` is sorted, so its inner states come first. The inner pattern
        // accepts, and no outer one does, when the last accepting state is inner.
        if node.from.is_some()
            && node
                .live
                .iter()
                .rfind(accepts)
                .is_some_and(|&s| s < inner_states)
        {
            let mut path = Vec::new();
            let mut at = node;
            while let Some((prev, segment)) = &at.from {
                path.push(segment.clone());
                at = &nodes[*prev];
            }
            path.reverse();
            return Ok(Some(path));
        }

        // Each live edge, as its pattern, its matcher and where it leads.
        let edges: Vec<(usize, &SegmentMatcher, usize)> = node
            .live
            .iter()
            .flat_map(|&s| {
                let n = owner[s];
                let nfa = nfas[n];
                nfa.consume[s - offsets[n]]
                    .iter()
                    .map(move |e| (n, &nfa.matchers[e.matcher], e.to))
            })
            .collect();
        let of = |inner: bool| -> Vec<&SegmentMatcher> {
            edges
                .iter()
                .filter(|(n, ..)| (*n == 0) == inner)
                .map(|(_, m, _)| *m)
                .collect()
        };
        let kinds = profiler.profiles(&of(true), &of(false))?;
        // Where each glob leads, so a kind of segment visits only the globs that
        // accept it.
        let mut targets: HashMap<&str, Vec<(usize, usize)>> = HashMap::new();
        for (n, matcher, to) in &edges {
            targets.entry(&matcher.glob).or_default().push((*n, *to));
        }
        profiler.budget.spend(edges.len())?;
        let mut found = Vec::new();
        for kind in kinds.iter() {
            let mut live = Vec::new();
            for &(n, to) in kind.accepted.iter().flat_map(|g| &targets[g.as_str()]) {
                profiler.budget.spend(nfas[n].closures[to].len())?;
                live.extend(closure(n, to));
            }
            let live = sorted(live);
            if visited.insert(live.clone()) {
                found.push(Node {
                    live,
                    from: Some((head, kind.segment.clone())),
                });
            }
        }
        nodes.extend(found);
        head += 1;
    }
    Ok(None)
}
