//! Objects, trees and ref plumbing on real git, in throwaway repositories.

use std::fs;
use std::path::Path;

use typed_git::testing::{GitFixture, MakeGitFixtureOptions, make_git_fixture};
use typed_git::{
    CallOptions, CatFileBatchOptions, CatFileEntry, EMPTY_TREE_SHA1, EMPTY_TREE_SHA256,
    ForEachRefOptions, Git, GitFailure, GitFailureKind, HashObjectFileOptions, HashObjectOptions,
    LsTreeOptions, MergeTreeOutcome, MktreeEntry, ObjectFormat, ObjectType,
};

fn fixture() -> GitFixture {
    make_git_fixture(&MakeGitFixtureOptions::new()).unwrap()
}

fn outside() -> (tempfile::TempDir, Git) {
    let dir = tempfile::tempdir().unwrap();
    let git = Git::new(dir.path());
    (dir, git)
}

fn is_sha1(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The message and git's output of a failure, for matching git's words.
fn said(err: &GitFailure) -> String {
    format!("{err}\n{}", err.detail().unwrap_or_default())
}

fn stdout(git: &Git, argv: &[&str]) -> String {
    git.raw_checked(argv).unwrap().stdout_lossy().into_owned()
}

/// Whether the git on PATH has `merge-tree --write-tree` (2.38).
fn has_merge_tree(git: &Git) -> bool {
    git.version().unwrap().release >= typed_git::GitFeature::MergeTreeWriteTree.minimum()
}

// ── cat-file --batch ────────────────────────────────────────────────────────

/// A repository with a text blob, a NUL blob, bytes that are not UTF-8, and a
/// directory.
fn batch_fixture() -> GitFixture {
    let fx = fixture();
    let dir = fx.dir();
    fs::create_dir(dir.join("dir")).unwrap();
    fs::write(dir.join("a.txt"), "hello\n").unwrap();
    fs::write(dir.join("bin.dat"), [1, 2, 0, 3, 10, 4]).unwrap();
    fs::write(dir.join("latin1.txt"), [0xe9, 0xff, 0x0a]).unwrap();
    fs::write(dir.join("with space.txt"), "spaced\n").unwrap();
    fs::write(dir.join("dir").join("big.txt"), "x".repeat(5000)).unwrap();
    fs::write(dir.join("empty.txt"), "").unwrap();
    fx.commit("first", &[]).unwrap();
    fx
}

#[test]
fn cat_file_batch_reads_blobs_byte_for_byte_and_classifies_the_rest() {
    let fx = batch_fixture();
    let names = [
        "HEAD:a.txt",
        "HEAD:bin.dat",
        "HEAD:latin1.txt",
        "HEAD:with space.txt",
        "HEAD:empty.txt",
        "HEAD:dir",
        "HEAD:nope.txt",
        "HEAD:dir/big.txt",
    ];
    let got = fx
        .git()
        .cat_file_batch(&names, &CatFileBatchOptions::new().max_bytes(1000))
        .unwrap();
    let keys: Vec<&str> = got.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(keys, names);
    let entry = |name: &str| &got.iter().find(|(n, _)| n == name).unwrap().1;
    assert!(
        matches!(entry("HEAD:a.txt"), CatFileEntry::Text { size: 6, bytes, .. } if bytes == b"hello\n")
    );
    assert!(
        matches!(entry("HEAD:bin.dat"), CatFileEntry::Binary { bytes, .. } if bytes == &[1, 2, 0, 3, 10, 4])
    );
    assert!(
        matches!(entry("HEAD:latin1.txt"), CatFileEntry::Text { bytes, .. } if bytes == &[0xe9, 0xff, 0x0a])
    );
    assert!(matches!(
        entry("HEAD:with space.txt"),
        CatFileEntry::Text { size: 7, .. }
    ));
    assert!(matches!(
        entry("HEAD:empty.txt"),
        CatFileEntry::Text { size: 0, .. }
    ));
    assert!(
        matches!(entry("HEAD:dir"), CatFileEntry::NotBlob { object_type, .. } if object_type == "tree")
    );
    assert_eq!(entry("HEAD:nope.txt"), &CatFileEntry::Missing);
    assert!(matches!(
        entry("HEAD:dir/big.txt"),
        CatFileEntry::TooLarge { size: 5000, .. }
    ));
}

#[test]
fn chunk_bytes_splits_the_reads_and_the_chunks_cover_every_name_once() {
    let fx = batch_fixture();
    let git = fx.git();
    let names = [
        "HEAD:a.txt",
        "HEAD:with space.txt",
        "HEAD:dir/big.txt",
        "HEAD:nope",
    ];
    let opts = CatFileBatchOptions::new().chunk_bytes(8);
    let chunks: Vec<_> = git
        .cat_file_batch_chunks(&names, &opts)
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(chunks.len(), 3);
    let mut seen: Vec<&str> = chunks.iter().flatten().map(|(n, _)| n.as_str()).collect();
    seen.sort_unstable();
    let mut want = names.to_vec();
    want.sort_unstable();
    assert_eq!(seen, want);
    // The entries that need no read come with the first chunk.
    assert!(chunks[0].contains(&("HEAD:nope".to_string(), CatFileEntry::Missing)));

    let whole = git.cat_file_batch(&names, &opts).unwrap();
    assert_eq!(
        whole,
        git.cat_file_batch(&names, &CatFileBatchOptions::new())
            .unwrap()
    );
}

#[test]
fn shas_work_as_names_duplicates_collapse_and_no_names_is_empty() {
    let fx = batch_fixture();
    let git = fx.git();
    let sha = stdout(git, &["rev-parse", "HEAD:a.txt"]).trim().to_string();
    let got = git
        .cat_file_batch(&[&sha, &sha, "HEAD:a.txt"], &CatFileBatchOptions::new())
        .unwrap();
    let keys: Vec<&str> = got.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(keys, [sha.as_str(), "HEAD:a.txt"]);
    assert_eq!(got[0].1, got[1].1);
    assert!(
        git.cat_file_batch(&[], &CatFileBatchOptions::new())
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_bad_name_is_refused_and_a_failing_git_is_the_classified_failure() {
    let fx = batch_fixture();
    for bad in ["", "a\nb", "a\0b", "HEAD:a.txt\r"] {
        let err = fx
            .git()
            .cat_file_batch(&[bad], &CatFileBatchOptions::new())
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
    }
    let (_dir, git) = outside();
    let err = git
        .cat_file_batch(&["HEAD:a.txt"], &CatFileBatchOptions::new())
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::NotARepo, "{err}");
}

// ── file_bytes_at ───────────────────────────────────────────────────────────

#[test]
fn file_bytes_at_reads_a_blob_byte_for_byte_and_none_when_it_is_not_there() {
    let fx = batch_fixture();
    let git = fx.git();
    // A textconv would rewrite the bytes `git show` prints; cat-file blob
    // ignores it.
    fs::write(fx.dir().join(".gitattributes"), "*.dat diff=upper\n").unwrap();
    git.raw_checked(["config", "diff.upper.textconv", "tr a-z A-Z <"])
        .unwrap();
    fx.commit("attributes", &[]).unwrap();
    assert_eq!(
        git.file_bytes_at("HEAD", "bin.dat").unwrap(),
        Some(vec![1, 2, 0, 3, 10, 4])
    );
    assert_eq!(
        git.file_bytes_at("HEAD", "latin1.txt").unwrap(),
        Some(vec![0xe9, 0xff, 0x0a])
    );
    assert_eq!(
        git.file_bytes_at("HEAD", "empty.txt").unwrap(),
        Some(vec![])
    );
    // The path is from the root; `./` makes it relative to the cwd.
    let sub = git.at(fx.dir().join("dir"));
    assert_eq!(
        sub.file_bytes_at("HEAD", "dir/big.txt")
            .unwrap()
            .unwrap()
            .len(),
        5000
    );
    assert_eq!(
        sub.file_bytes_at("HEAD", "./big.txt")
            .unwrap()
            .unwrap()
            .len(),
        5000
    );
    assert_eq!(git.file_bytes_at("HEAD", "nope.txt").unwrap(), None);
    assert_eq!(git.file_bytes_at("no-such-rev", "a.txt").unwrap(), None);
    // A tree is not a file.
    assert_eq!(git.file_bytes_at("HEAD", "dir").unwrap(), None);
    assert_eq!(
        git.file_bytes_at("-x", "a.txt").unwrap_err().kind(),
        GitFailureKind::Refused
    );
}

// ── for-each-ref ────────────────────────────────────────────────────────────

#[test]
fn for_each_ref_and_refs_answer_empty_for_no_match_and_fail_outside_a_repo() {
    let fx = fixture();
    let git = fx.git();
    // An empty repository has no refs yet, and says so.
    assert!(
        git.for_each_ref(&["refs/heads/"], &ForEachRefOptions::new())
            .unwrap()
            .is_empty()
    );
    let head = fx.commit("one", &[("a.txt", "a\n")]).unwrap();
    let refs = git.refs(&["refs/heads/"]).unwrap();
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0].refname, "refs/heads/main");
    assert_eq!(refs[0].sha, head);
    assert_eq!(
        git.for_each_ref(
            &["refs/heads/"],
            &ForEachRefOptions::new().format("%(refname:short)")
        )
        .unwrap(),
        ["main"]
    );
    assert!(
        git.for_each_ref(&["refs/no-such/"], &ForEachRefOptions::new())
            .unwrap()
            .is_empty()
    );
    git.raw_checked(["branch", "topic"]).unwrap();
    assert_eq!(
        git.for_each_ref(
            &[],
            &ForEachRefOptions::new()
                .format("%(refname)")
                .count(1)
                .contains(&head)
        )
        .unwrap(),
        ["refs/heads/main"]
    );
    // An unknown sort field is a failure, not an empty answer.
    assert!(
        git.for_each_ref(
            &["refs/heads/"],
            &ForEachRefOptions::new().sort("nosuchfield")
        )
        .is_err()
    );
    let (_dir, out) = outside();
    assert_eq!(
        out.refs(&["refs/heads/"]).unwrap_err().kind(),
        GitFailureKind::NotARepo
    );
}

// ── ls-tree ─────────────────────────────────────────────────────────────────

#[test]
fn ls_tree_lists_a_tree_sizes_blobs_under_long_and_fails_on_a_bad_rev() {
    let fx = fixture();
    let git = fx.git();
    fx.commit(
        "one",
        &[
            ("docs/a.md", "two\n"),
            ("docs/b c.md", "x"),
            ("top.txt", "t"),
        ],
    )
    .unwrap();
    let entries = git
        .ls_tree("HEAD", &LsTreeOptions::new().recursive(true).long(true))
        .unwrap();
    let a = entries.iter().find(|e| e.path == "docs/a.md").unwrap();
    assert_eq!(a.object_type, ObjectType::Blob);
    assert_eq!(a.mode, "100644");
    assert!(is_sha1(&a.sha));
    assert_eq!(a.size_bytes, Some(4));
    assert!(entries.iter().any(|e| e.path == "docs/b c.md"));
    let top = git
        .ls_tree("HEAD", &LsTreeOptions::new().long(true))
        .unwrap();
    let docs = top.iter().find(|e| e.path == "docs").unwrap();
    assert_eq!(
        (docs.object_type, docs.mode.as_str(), docs.size_bytes),
        (ObjectType::Tree, "040000", None)
    );
    let only = git
        .ls_tree("HEAD", &LsTreeOptions::new().paths(["docs/a.md"]))
        .unwrap();
    assert_eq!(only.len(), 1);
    // A pathspec matching nothing is exit 0 with empty stdout: absence.
    assert!(
        git.ls_tree("HEAD", &LsTreeOptions::new().paths(["no-such-dir"]))
            .unwrap()
            .is_empty()
    );
    // A rev that does not resolve is 128, never "the tree is empty".
    assert!(git.ls_tree("no-such-rev", &LsTreeOptions::new()).is_err());
    let (_dir, out) = outside();
    assert!(out.ls_tree("HEAD", &LsTreeOptions::new()).is_err());
}

// ── commit-tree, read-tree, write-tree ──────────────────────────────────────

#[test]
fn commit_tree_writes_a_commit_and_moves_nothing() {
    let fx = fixture();
    fx.commit("one", &[("a.txt", "one\n")]).unwrap();
    let head = fx.commit("two", &[("a.txt", "one\ntwo\n")]).unwrap();
    let git = fx.git();
    let sha = git.commit_tree("HEAD^{tree}", &["HEAD"], "probe").unwrap();
    assert!(is_sha1(&sha));
    assert_eq!(stdout(git, &["rev-parse", &format!("{sha}^")]).trim(), head);
    // An object, not a ref: HEAD did not move and the tree is clean.
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(head));
    assert_eq!(stdout(git, &["status", "--porcelain"]), "");
    // The message may start with a dash: git takes it as the value of -m.
    let dashed = git
        .commit_tree("HEAD^{tree}", &[], "--not-an-option")
        .unwrap();
    assert_eq!(
        stdout(git, &["log", "-1", "--format=%s", &dashed]).trim(),
        "--not-an-option"
    );
    assert!(
        git.commit_tree("HEAD^{tree}", &["no-such-rev"], "m")
            .is_err()
    );
}

#[test]
fn a_snapshot_is_built_in_a_temporary_index_and_the_real_one_is_untouched() {
    let fx = fixture();
    fx.commit("one", &[("a.txt", "one\n")]).unwrap();
    let git = fx.git();
    fs::write(fx.dir().join("a.txt"), "changed\n").unwrap();
    fs::write(fx.dir().join("new.txt"), "new\n").unwrap();
    let before = stdout(git, &["status", "--porcelain"]);
    let index = fx.dir().join(".git").join("snapshot-index");
    let temp = git.with_call(&CallOptions::new().env("GIT_INDEX_FILE", &index));
    temp.read_tree("HEAD").unwrap();
    temp.raw_checked(["add", "--all", "--", "."]).unwrap();
    let tree = temp.write_tree().unwrap();
    let paths: Vec<String> = git
        .ls_tree(&tree, &LsTreeOptions::new().recursive(true))
        .unwrap()
        .into_iter()
        .map(|e| e.path)
        .collect();
    assert_eq!(paths, ["a.txt", "new.txt"]);
    assert_eq!(stdout(git, &["status", "--porcelain"]), before);
    assert!(git.read_tree("no-such-rev").is_err());
}

// ── hash-object and mktree ──────────────────────────────────────────────────

#[test]
fn hash_object_and_mktree_against_a_real_repository() {
    let fx = fixture();
    let git = fx.git();
    let plain = HashObjectOptions::new();
    let write = HashObjectOptions::new().write(true);
    // The well-known ids: the same bytes give the same sha everywhere.
    assert_eq!(
        git.hash_object("hello\n", &plain).unwrap(),
        "ce013625030ba8dba906f756967f9e9ca394464a"
    );
    assert_eq!(
        git.hash_object("", &plain).unwrap(),
        "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
    );
    // Empty content as a tree is the empty tree.
    assert_eq!(
        git.hash_object("", &plain.clone().object_type(ObjectType::Tree))
            .unwrap(),
        EMPTY_TREE_SHA1
    );
    // Content that is not a well-formed commit is git's to refuse.
    assert!(
        git.hash_object("junk", &plain.clone().object_type(ObjectType::Commit))
            .is_err()
    );
    // Without `write` the sha is computed and nothing is stored.
    assert!(
        !git.object_exists("ce013625030ba8dba906f756967f9e9ca394464a")
            .unwrap()
    );

    let text = "h\u{e9}llo, w\u{f6}rld \u{2713}\r\nno trailing newline";
    let blob = git.hash_object(text, &write).unwrap();
    assert!(git.object_exists(&blob).unwrap());
    assert_eq!(
        git.raw_checked(["cat-file", "blob", &blob]).unwrap().stdout,
        text.as_bytes()
    );
    // Bytes that are not UTF-8 survive, which the twin's string cannot carry.
    let raw = git.hash_object([0xff, 0, 0xfe], &write).unwrap();
    assert_eq!(
        git.raw_checked(["cat-file", "blob", &raw]).unwrap().stdout,
        [0xff, 0, 0xfe]
    );

    assert_eq!(git.mktree(&[]).unwrap(), EMPTY_TREE_SHA1);
    let inner = git
        .mktree(&[MktreeEntry::new("100644", &blob, "inner.txt")])
        .unwrap();
    let tree = git
        .mktree(&[
            MktreeEntry::new("100644", &blob, "z last"),
            MktreeEntry::new("100755", &blob, "a\nfirst"),
            MktreeEntry::new("040000", &inner, "dir"),
        ])
        .unwrap();
    let rows = git.ls_tree(&tree, &LsTreeOptions::new()).unwrap();
    // git sorts the entries itself, and the names survive whole.
    let seen: Vec<(&str, ObjectType, &str)> = rows
        .iter()
        .map(|r| (r.mode.as_str(), r.object_type, r.path.as_str()))
        .collect();
    assert_eq!(
        seen,
        [
            ("100755", ObjectType::Blob, "a\nfirst"),
            ("040000", ObjectType::Tree, "dir"),
            ("100644", ObjectType::Blob, "z last"),
        ]
    );
    // An ls-tree row is an mktree entry, so a tree reads back to itself.
    let back: Vec<MktreeEntry> = rows.iter().map(MktreeEntry::from).collect();
    assert_eq!(git.mktree(&back).unwrap(), tree);

    // An object not in the store, or not of the mode's type, is git's to refuse.
    let missing = git.mktree(&[MktreeEntry::new("100644", "1".repeat(40), "x")]);
    assert_eq!(missing.unwrap_err().kind(), GitFailureKind::Exit);
    assert!(
        git.mktree(&[MktreeEntry::new("040000", &blob, "x")])
            .is_err()
    );
    // Except a submodule commit, which lives in another repository.
    assert!(is_sha1(
        &git.mktree(&[MktreeEntry::new("160000", "a".repeat(40), "sub")])
            .unwrap()
    ));
    // Objects only: no commit, no ref.
    assert!(!git.has_history().unwrap());
}

#[test]
fn hash_object_file_reads_the_file_filtered_unless_told_not_to() {
    let fx = fixture();
    let git = fx.git();
    fs::write(fx.dir().join("crlf.txt"), "a\r\nb\r\n").unwrap();
    git.raw_checked(["config", "core.autocrlf", "true"])
        .unwrap();
    let lf = git
        .hash_object("a\nb\n", &HashObjectOptions::new())
        .unwrap();
    let crlf = git
        .hash_object("a\r\nb\r\n", &HashObjectOptions::new())
        .unwrap();
    // As `git add` would store it: the line endings converted.
    assert_eq!(
        git.hash_object_file("crlf.txt", &HashObjectFileOptions::new())
            .unwrap(),
        lf
    );
    let raw = HashObjectFileOptions::new().no_filters(true).write(true);
    assert_eq!(git.hash_object_file("crlf.txt", &raw).unwrap(), crlf);
    assert!(git.object_exists(&crlf).unwrap());
    // An absolute path, and a name that starts with a dash.
    fs::write(fx.dir().join("-dash.txt"), "hello\n").unwrap();
    assert_eq!(
        git.hash_object_file(fx.dir().join("-dash.txt"), &HashObjectFileOptions::new())
            .unwrap(),
        "ce013625030ba8dba906f756967f9e9ca394464a"
    );
    assert_eq!(
        git.hash_object_file("-dash.txt", &HashObjectFileOptions::new())
            .unwrap(),
        "ce013625030ba8dba906f756967f9e9ca394464a"
    );
    assert!(
        git.hash_object_file("no-such-file", &HashObjectFileOptions::new())
            .is_err()
    );
}

#[test]
fn object_format_and_the_empty_tree_in_both_formats() {
    let fx = fixture();
    let git = fx.git();
    let format = git.object_format().unwrap();
    assert_eq!(format, ObjectFormat::Sha1);
    // The empty tree exists in every repository without being written.
    assert!(git.object_exists(format.empty_tree_id()).unwrap());
    assert_eq!(git.mktree(&[]).unwrap(), format.empty_tree_id());

    let dir = tempfile::tempdir().unwrap();
    let wide = Git::new(dir.path());
    wide.raw_checked(["init", "--quiet", "--object-format=sha256"])
        .unwrap();
    assert_eq!(wide.object_format().unwrap(), ObjectFormat::Sha256);
    assert_eq!(wide.mktree(&[]).unwrap(), EMPTY_TREE_SHA256);
    let (_dir, out) = outside();
    assert!(out.object_format().is_err());
}

/// Names git's fsck reports as `hasDotgit`, besides `.git` in any case.
fn dotgit_aliases() -> Vec<&'static str> {
    let mut names = vec![
        "git~1",
        "GIT~1",
        ".git.",
        ".git ",
        ".git. . ",
        ".git:x",
        ".Git::$INDEX_ALLOCATION",
        ".git\\x",
        "x\\.git",
        "a\\git~1",
        "git~1 .",
        "git~1:x",
        ".g\u{200c}it",
        "\u{feff}.GIT",
        ".git\u{206f}",
    ];
    if cfg!(windows) {
        names.push(".gi\u{200c}t\\x");
    }
    names
}

/// Names git's fsck treats as `.gitmodules`.
fn gitmodules_aliases() -> Vec<&'static str> {
    let mut names = vec![
        ".gitmodules",
        ".GITMODULES",
        ".gitmodules.",
        ".gitmodules :x",
        ".gitmod\u{200c}ules",
        "gitmod~1",
        "GITMOD~4",
        "gitmod~1 ",
        "gi7eba~1",
        "GI7EBA~9",
        "gi7eb~12",
        "x\\.gitmodules",
        "x\\gitmod~1",
    ];
    if cfg!(windows) {
        names.extend([".gitmodules\\x", ".gitmod\u{200c}ules\\x"]);
    }
    names
}

/// Ordinary names close to both lists.
fn near_misses() -> Vec<&'static str> {
    let mut names = vec![
        "git",
        ".gi",
        ".gitx",
        ".git-x",
        "git~2",
        "git~1x",
        ".git\u{200c}.",
        ".g\u{130}t",
        "gitmodules",
        ".gitmodulesx",
        "gitmod~1\\x",
        "gi7eba~1\\x",
        ".gitmodules.\\x",
        "gitmod~",
        "gitmod~5",
        "gi7ebc~1",
        "gi7eba~1x",
        "\u{feff}gitmod~1",
    ];
    if !cfg!(windows) {
        names.extend([
            ".gi\u{200c}t\\x",
            ".gitmodules\\x",
            ".gitmod\u{200c}ules\\x",
        ]);
    }
    names
}

#[test]
fn mktree_refuses_exactly_the_names_git_fsck_reports() {
    // Write each name with git's own mktree, which takes them all, and ask
    // fsck: the lists must match what git checks, not what we expect.
    let fx = fixture();
    let git = fx.git();
    let blob = git
        .hash_object("x\n", &HashObjectOptions::new().write(true))
        .unwrap();
    let write = |mode: &str, path: &str| {
        let input = format!("{mode} blob {blob}\t{path}\0");
        git.with_call(&CallOptions::new().input(input))
            .raw_checked(["mktree", "-z"])
            .unwrap()
            .stdout_lossy()
            .trim()
            .to_string()
    };
    let mut cases = Vec::new();
    for path in dotgit_aliases() {
        cases.push((path, write("100644", path), Some("hasDotgit")));
        let refused = git.mktree(&[MktreeEntry::new("100644", &blob, path)]);
        assert_eq!(
            refused.unwrap_err().kind(),
            GitFailureKind::Refused,
            "{path:?}"
        );
    }
    for path in gitmodules_aliases() {
        cases.push((path, write("120000", path), Some("gitmodulesSymlink")));
        let refused = git.mktree(&[MktreeEntry::new("120000", &blob, path)]);
        assert_eq!(
            refused.unwrap_err().kind(),
            GitFailureKind::Refused,
            "{path:?}"
        );
    }
    for path in near_misses() {
        cases.push((path, write("120000", path), None));
        assert!(
            git.mktree(&[MktreeEntry::new("120000", &blob, path)])
                .is_ok(),
            "{path:?}"
        );
    }
    let fsck = git.raw(["fsck", "--strict", "--no-dangling"]);
    assert_ne!(fsck.exit_code(), Some(0));
    let report = format!("{}{}", fsck.stdout_lossy(), fsck.stderr_lossy());
    for (path, tree, want) in cases {
        let needle = format!("tree {tree}: ");
        let got = report.find(&needle).map(|at| {
            report[at + needle.len()..]
                .split(|c: char| !c.is_alphanumeric() && c != '_')
                .next()
                .unwrap_or_default()
        });
        assert_eq!((path, got), (path, want));
    }
}

// ── update-ref and delete-ref ───────────────────────────────────────────────

#[test]
fn update_ref_creates_moves_and_loses_the_race() {
    let fx = fixture();
    let base = fx.commit("base", &[("a.txt", "a\n")]).unwrap();
    let git = fx.git();
    let data = git
        .hash_object("one\n", &HashObjectOptions::new().write(true))
        .unwrap();
    let tree = git
        .mktree(&[MktreeEntry::new("100644", &data, "data")])
        .unwrap();
    let first = git.commit_tree(&tree, &[], "first").unwrap();
    let second = git.commit_tree(&tree, &[&first], "second").unwrap();

    git.update_ref("refs/heads/data", &first, None, Some("store: create"))
        .unwrap();
    assert_eq!(
        git.resolve_ref("refs/heads/data").unwrap(),
        Some(first.clone())
    );
    assert_eq!(
        stdout(git, &["reflog", "show", "--format=%gs", "refs/heads/data"]),
        "store: create\n"
    );
    // Creating again fails: the ref exists now.
    let err = git
        .update_ref("refs/heads/data", &second, None, None)
        .unwrap_err();
    assert!(
        said(&err).contains("reference already exists"),
        "{}",
        said(&err)
    );

    git.update_ref("refs/heads/data", &second, Some(&first), None)
        .unwrap();
    assert_eq!(
        git.resolve_ref("refs/heads/data").unwrap(),
        Some(second.clone())
    );
    // A stale old value fails and leaves the ref where it was.
    let stale = git
        .update_ref("refs/heads/data", &first, Some(&first), None)
        .unwrap_err();
    assert_eq!(stale.kind(), GitFailureKind::Exit);
    assert!(said(&stale).contains("but expected"), "{}", said(&stale));
    assert_eq!(
        git.resolve_ref("refs/heads/data").unwrap(),
        Some(second.clone())
    );
    // An old value for a ref that does not exist fails too.
    assert!(
        git.update_ref("refs/heads/none", &first, Some(&first), None)
            .is_err()
    );
    assert_eq!(git.resolve_ref("refs/heads/none").unwrap(), None);

    // HEAD, the index and the working tree did not move.
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(base.clone()));
    assert_eq!(stdout(git, &["status", "--porcelain"]), "");

    // HEAD on a branch moves the branch, under the same check.
    assert!(git.update_ref("HEAD", &second, Some(&first), None).is_err());
    git.update_ref("HEAD", &second, Some(&base), None).unwrap();
    assert_eq!(git.resolve_ref("refs/heads/main").unwrap(), Some(second));
    assert_eq!(git.head_ref().unwrap(), Some("main".into()));

    // git refuses an object that does not exist, and a tree on a branch.
    assert!(
        git.update_ref("refs/heads/x", &"1".repeat(40), None, None)
            .is_err()
    );
    assert!(git.update_ref("refs/heads/x", &tree, None, None).is_err());
    assert_eq!(git.resolve_ref("refs/heads/x").unwrap(), None);
    // A short name never reaches git.
    assert_eq!(
        git.update_ref("main", &base, None, None)
            .unwrap_err()
            .kind(),
        GitFailureKind::Refused
    );
}

#[test]
fn delete_ref_refuses_a_stale_expected_sha_and_leaves_the_ref() {
    let fx = fixture();
    let stale = fx.commit("one", &[("a.txt", "a\n")]).unwrap();
    let git = fx.git();
    git.raw_checked(["branch", "cas"]).unwrap();
    let moved = git.commit_tree("HEAD^{tree}", &["cas"], "moved").unwrap();
    git.update_ref("refs/heads/cas", &moved, Some(&stale), None)
        .unwrap();

    let err = git.delete_ref("refs/heads/cas", &stale).unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Exit);
    assert_eq!(
        git.resolve_ref("refs/heads/cas").unwrap(),
        Some(moved.clone())
    );

    git.delete_ref("refs/heads/cas", &moved).unwrap();
    assert!(!git.branch_exists("cas").unwrap());
}

// ── merge-tree ──────────────────────────────────────────────────────────────

/// A branch `name` off `from` with `files` committed, then back on main.
fn branch_with(fx: &GitFixture, name: &str, from: &str, files: &[(&str, &str)]) {
    fx.git()
        .raw_checked(["checkout", "--quiet", "-b", name, from])
        .unwrap();
    fx.commit(name, files).unwrap();
    fx.git()
        .raw_checked(["checkout", "--quiet", "main"])
        .unwrap();
}

#[test]
fn merge_tree_predicts_a_merge_without_touching_the_worktree() {
    let fx = fixture();
    let git = fx.git();
    if !has_merge_tree(git) {
        eprintln!("skipped: git older than 2.38 has no merge-tree --write-tree");
        return;
    }
    let base = fx.commit("base", &[("shared.txt", "base\n")]).unwrap();

    // A clean prediction names no conflicts and leaves the checkout alone.
    branch_with(&fx, "mt-clean", "main", &[("only.txt", "new\n")]);
    let out = git.merge_tree("main", "mt-clean", None).unwrap();
    let MergeTreeOutcome::Clean { tree } = &out else {
        panic!("{out:?}")
    };
    assert!(is_sha1(tree));
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(base.clone()));
    assert_eq!(stdout(git, &["status", "--porcelain"]), "");

    // A conflict names its paths: git's own list, not a scrape.
    branch_with(&fx, "mt-a", "main", &[("shared.txt", "a\n")]);
    branch_with(&fx, "mt-b", "main", &[("shared.txt", "b\n")]);
    let out = git.merge_tree("mt-a", "mt-b", None).unwrap();
    let MergeTreeOutcome::Conflict { tree, conflicts } = &out else {
        panic!("{out:?}")
    };
    assert_eq!(conflicts, &["shared.txt"]);
    assert!(is_sha1(tree));
    assert_eq!(stdout(git, &["ls-files", "--unmerged"]), "");

    // A pinned merge base: against itself, `mt-b` changes nothing.
    if git.version().unwrap().release >= typed_git::GitFeature::MergeTreeMergeBase.minimum() {
        let pinned = git.merge_tree("mt-a", "mt-b", Some("mt-b")).unwrap();
        assert!(
            matches!(pinned, MergeTreeOutcome::Clean { .. }),
            "{pinned:?}"
        );
    }

    // The predicted tree is real enough to commit and matches a live merge.
    let predicted = git.merge_tree("main", "mt-clean", None).unwrap();
    git.raw_checked(["merge", "--quiet", "--ff-only", "mt-clean"])
        .unwrap();
    assert_eq!(
        stdout(git, &["rev-parse", "HEAD^{tree}"]).trim(),
        predicted.tree()
    );

    // A name git cannot merge exits 1 like a conflict, and fails.
    assert!(git.merge_tree("main", "no-such-ref", None).is_err());
}

#[test]
fn merge_tree_returns_a_path_needing_quotes_raw() {
    let fx = fixture();
    let git = fx.git();
    if !has_merge_tree(git) {
        eprintln!("skipped: git older than 2.38 has no merge-tree --write-tree");
        return;
    }
    fx.commit("base", &[("base.txt", "b\n")]).unwrap();
    // A Windows file name cannot hold `"`; the `é` alone still needs quotes.
    let odd = if cfg!(windows) {
        "w\u{e9}ird name.txt"
    } else {
        "w\u{e9}ird \"name\".txt"
    };
    branch_with(&fx, "odd-a", "main", &[(odd, "a\n")]);
    branch_with(&fx, "odd-b", "main", &[(odd, "b\n")]);
    let out = git.merge_tree("odd-a", "odd-b", None).unwrap();
    assert!(
        matches!(&out, MergeTreeOutcome::Conflict { conflicts, .. } if conflicts == &[odd]),
        "{out:?}"
    );
}

// ── a branch named like a folder ────────────────────────────────────────────

#[test]
fn every_rev_taking_verb_reads_a_branch_named_like_a_folder() {
    // `next` is both a branch and a folder. None of these commands reads a
    // revision as a path, so none needs `--` after it: `git log next` would
    // fail as "ambiguous argument", these do not.
    let fx = fixture();
    let git = fx.git();
    fx.commit("one", &[("a.txt", "a\n")]).unwrap();
    fx.commit("two", &[("next/f.txt", "f\n")]).unwrap();
    git.raw_checked(["branch", "next"]).unwrap();
    git.raw_checked(["branch", "other", "HEAD~1"]).unwrap();
    assert!(Path::new(&fx.dir().join("next")).is_dir());
    assert_ne!(git.raw(["log", "-1", "next"]).exit_code(), Some(0));

    assert!(
        git.ls_tree("next", &LsTreeOptions::new())
            .unwrap()
            .iter()
            .any(|e| e.path == "next")
    );
    assert_eq!(
        git.ls_tree(
            "next",
            &LsTreeOptions::new().recursive(true).paths(["next"])
        )
        .unwrap()[0]
            .path,
        "next/f.txt"
    );
    assert_eq!(
        git.file_bytes_at("next", "next/f.txt").unwrap(),
        Some(b"f\n".to_vec())
    );
    let got = git
        .cat_file_batch(&["next:next/f.txt"], &CatFileBatchOptions::new())
        .unwrap();
    assert!(matches!(&got[0].1, CatFileEntry::Text { bytes, .. } if bytes == b"f\n"));
    let commit = git
        .commit_tree("next^{tree}", &["next"], "on next")
        .unwrap();
    assert!(is_sha1(&commit));
    let index = fx.dir().join(".git").join("next-index");
    git.with_call(&CallOptions::new().env("GIT_INDEX_FILE", &index))
        .read_tree("next")
        .unwrap();
    assert_eq!(
        git.refs(&["refs/heads/next"]).unwrap()[0].refname,
        "refs/heads/next"
    );
    if has_merge_tree(git) {
        assert!(matches!(
            git.merge_tree("next", "other", None).unwrap(),
            MergeTreeOutcome::Clean { .. }
        ));
    }
    let next = git.resolve_ref("next").unwrap().unwrap();
    git.update_ref("refs/heads/next", &commit, Some(&next), None)
        .unwrap();
    git.delete_ref("refs/heads/next", &commit).unwrap();
}
