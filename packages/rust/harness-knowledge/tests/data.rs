//! The data file this crate ships: that it is the TypeScript package's, and
//! that every value in it can be looked up.
//!
//! `data/harness-knowledge.json` is a copy of the file
//! `@osdlc/harness-knowledge` compiles from the harness reference corpus
//! (`packages/ts/harness-knowledge/data/`, written by that package's build and
//! not committed there). A published crate cannot read outside its folder, so
//! it ships its own copy. The TypeScript build refreshes the copy whenever the
//! compiled values change; see the README, "Where the data comes from".

use std::path::Path;

use harness_knowledge::{
    Accept, KNOWLEDGE_JSON, LookupQuery, SCHEMA_JSON, Versioning, load_knowledge, lookup,
};
use serde_json::Value;

const TS_DATA: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../ts/harness-knowledge/data"
);

const REFRESH: &str = "Refresh the crate's copy: run `pnpm --filter '@osdlc/harness-knowledge...' run build` \
     from the repository root, which compiles the corpus and copies the file into \
     packages/rust/harness-knowledge/data/ when its values changed, then commit it.";

/// The compiled file without where it came from: the `corpus` block, and the
/// repository, commit and corpus folder at the start of each `basis`. Two
/// files that agree here hold the same values from the same statements. The
/// same reduction as `withoutSource` in the TypeScript package's
/// `scripts/check-release.ts`.
fn without_source(text: &str) -> Value {
    let mut k: Value = serde_json::from_str(text).expect("the file is JSON");
    let corpus = &k["corpus"];
    let prefix = format!(
        "https://github.com/{}/blob/{}/{}/",
        corpus["repo"].as_str().expect("corpus.repo"),
        corpus["commit"].as_str().expect("corpus.commit"),
        corpus["path"].as_str().expect("corpus.path"),
    );
    k["corpus"] = Value::Null;
    for v in k["values"].as_array_mut().expect("values") {
        let basis = v["basis"].as_str().expect("basis");
        let rest = basis
            .strip_prefix(&prefix)
            .unwrap_or_else(|| panic!("basis is outside the corpus: {basis}"))
            .to_owned();
        v["basis"] = Value::String(rest);
    }
    k
}

#[test]
fn the_copy_holds_what_the_typescript_build_compiles() {
    let ts = Path::new(TS_DATA).join("harness-knowledge.json");
    let Ok(text) = std::fs::read_to_string(&ts) else {
        // The TypeScript file is built, not committed. Without a build there is
        // nothing to compare; CI compares in .github/workflows/harness-reference.yml.
        eprintln!("skipped: {} is not built. {REFRESH}", ts.display());
        return;
    };
    assert!(
        without_source(KNOWLEDGE_JSON) == without_source(&text),
        "packages/rust/harness-knowledge/data/harness-knowledge.json differs from {}. {REFRESH}",
        ts.display()
    );
}

#[test]
fn the_schema_is_the_typescript_package_schema() {
    let ts = Path::new(TS_DATA).join("harness-knowledge.schema.json");
    let text = std::fs::read_to_string(&ts).expect("the schema is committed in the TS package");
    assert!(
        SCHEMA_JSON == text,
        "packages/rust/harness-knowledge/data/harness-knowledge.schema.json differs from {}. {REFRESH}",
        ts.display()
    );
}

#[test]
fn every_basis_link_starts_with_the_corpus_the_file_names() {
    let k = load_knowledge();
    let prefix = k.basis_prefix();
    assert_eq!(k.schema, 1);
    for v in &k.values {
        assert!(v.basis.starts_with(&prefix), "{}", v.basis);
    }
}

#[test]
fn every_value_names_a_known_harness_and_subject() {
    let k = load_knowledge();
    for v in &k.values {
        assert!(
            k.harnesses.contains_key(&v.harness),
            "{} {}",
            v.harness,
            v.subject
        );
        assert!(
            k.subjects.contains_key(&v.subject),
            "{} {}",
            v.harness,
            v.subject
        );
    }
}

#[test]
fn every_value_in_the_file_is_found_by_a_lookup_at_its_own_scope() {
    let k = load_knowledge();
    for v in &k.values {
        // Any version below `until` will do for a value that has no `since`.
        let oldest = match k.harnesses[&v.harness].versioning {
            Versioning::Date => "1970-01-01",
            _ => "0.0.0-0",
        };
        let version = match (&v.scope.since, &v.scope.until) {
            (Some(since), _) => Some(since.clone()),
            (None, Some(_)) => Some(oldest.to_owned()),
            (None, None) => None,
        };
        let query = LookupQuery {
            version,
            platform: v.scope.platform.first().cloned(),
            model: v.scope.model.clone(),
            accept: Accept {
                weak: true,
                disputed: true,
            },
        };
        let found = lookup(k, &v.harness, &v.subject, &query)
            .unwrap_or_else(|e| panic!("{} {}: {e}", v.harness, v.subject))
            .unwrap_or_else(|| panic!("not found: {}", v.basis));
        // An undisputed value of the same scope wins over a disputed one.
        if !v.disputed {
            assert_eq!(found.basis, v.basis);
        }
    }
}

#[test]
fn the_file_round_trips_through_the_types() {
    let k = load_knowledge();
    let again: Value = serde_json::to_value(k).expect("serializes");
    let original: Value = serde_json::from_str(KNOWLEDGE_JSON).expect("parses");
    assert!(again == original, "a value read and written changes");
}
