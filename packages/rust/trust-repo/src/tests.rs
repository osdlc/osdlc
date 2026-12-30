use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::*;

fn vars(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: BTreeMap<String, String> = pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    move |name| map.get(name).cloned()
}

/// A store in a temporary folder, and a repository folder beside it.
fn store_and_repo() -> (tempfile::TempDir, TrustStore, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let store = TrustStore::at(dir.path().join("state/tool/trusted"));
    let repo = dir.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    (dir, store, repo)
}

/// `parts` joined under the platform's root, so the paths are absolute on Windows too.
fn abs(parts: &[&str]) -> PathBuf {
    let mut path = PathBuf::from(if cfg!(windows) { "C:\\" } else { "/" });
    path.extend(parts);
    path
}

#[test]
fn store_dir_takes_an_absolute_xdg_state_home() {
    let home = abs(&["home", "u"]);
    let state = abs(&["x", "state"]);
    assert_eq!(
        trust_store_dir(
            "mytool",
            &vars(&[("XDG_STATE_HOME", state.to_str().unwrap())]),
            &home
        ),
        state.join("mytool").join("trusted")
    );
    assert_eq!(
        trust_store_dir("mytool", &vars(&[("XDG_STATE_HOME", "~/st")]), &home),
        home.join("st").join("mytool").join("trusted")
    );
}

#[test]
fn store_dir_falls_back_when_xdg_state_home_is_unset_blank_or_relative() {
    let home = abs(&["home", "u"]);
    let fallback = home
        .join(".local")
        .join("state")
        .join("mytool")
        .join("trusted");
    for given in [
        &[][..],
        &[("XDG_STATE_HOME", "  ")],
        &[("XDG_STATE_HOME", "rel/state")],
    ] {
        assert_eq!(
            trust_store_dir("mytool", &vars(given), &home),
            fallback,
            "{given:?}"
        );
    }
}

#[test]
fn marker_name_is_the_slugged_basename_and_the_hash_of_the_root() {
    assert_eq!(
        marker_name(Path::new("/home/a/my repo")),
        "my-repo-fe076599713ac3a6"
    );
    assert!(marker_name(Path::new("/")).starts_with("root-"));
    // One dash per UTF-16 unit, as the TypeScript library's replace gives.
    assert_eq!(slug("a\u{e9}\u{1f600}b"), "a---b");
}

#[test]
fn trust_twice_is_already_trusted_the_second_time() {
    let (_dir, store, repo) = store_and_repo();
    assert!(!store.is_trusted(&repo).unwrap());
    let first = store.trust(&repo).unwrap();
    assert!(!first.already_trusted);
    assert!(first.marker.is_file());
    let second = store.trust(&repo).unwrap();
    assert!(second.already_trusted);
    assert_eq!(second.marker, first.marker);
    assert!(store.is_trusted(&repo).unwrap());
    let text = std::fs::read_to_string(&first.marker).unwrap();
    assert_eq!(text, format!("{}\n", first.root.display()));
}

#[cfg(unix)]
#[test]
fn a_symlink_to_a_trusted_root_is_trusted() {
    let (dir, store, repo) = store_and_repo();
    store.trust(&repo).unwrap();
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&repo, &link).unwrap();
    assert!(store.is_trusted(&link).unwrap());
    assert_eq!(
        store.marker_path(&link).unwrap(),
        store.marker_path(&repo).unwrap()
    );
}

#[cfg(unix)]
#[test]
fn the_folder_is_0700_and_the_marker_0600() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let (_dir, store, repo) = store_and_repo();
    let marker = store.trust(&repo).unwrap().marker;
    assert_eq!(mode(store.dir()), 0o700);
    assert_eq!(mode(&marker), 0o600);
    // Looser modes, as an older writer may have left them, are tightened by the next trust.
    std::fs::set_permissions(store.dir(), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::set_permissions(&marker, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(store.trust(&repo).unwrap().already_trusted);
    assert_eq!(mode(store.dir()), 0o700);
    assert_eq!(mode(&marker), 0o600);
}

#[cfg(unix)]
#[test]
fn trust_tightens_markers_only_and_leaves_other_files_alone() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let set = |path: &Path, bits: u32| {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(bits)).unwrap();
    };
    let (dir, store, repo) = store_and_repo();
    let other = dir.path().join("other");
    std::fs::create_dir(&other).unwrap();
    let other_marker = store.trust(&other).unwrap().marker;
    set(&other_marker, 0o644);
    let foreign = store.dir().join("run.sh");
    std::fs::write(&foreign, "#!/bin/sh\n").unwrap();
    set(&foreign, 0o755);
    // A marker name, but not that of the root it holds.
    let posing = store.dir().join(marker_name(&repo.join("x")));
    std::fs::write(&posing, format!("{}\n", other.display())).unwrap();
    set(&posing, 0o644);

    let marker = store.trust(&repo).unwrap().marker;
    assert_eq!(mode(&marker), 0o600);
    assert_eq!(mode(&other_marker), 0o600);
    assert_eq!(mode(&foreign), 0o755);
    assert_eq!(mode(&posing), 0o644);
    assert_eq!(mode(store.dir()), 0o700);
}

#[cfg(unix)]
#[test]
fn trust_does_not_follow_a_marker_that_is_a_link() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let (dir, store, repo) = store_and_repo();
    // The store's owner linked the marker in from elsewhere, as a dotfiles manager does.
    let outside = dir.path().join("outside-marker");
    // A marker counts when it holds the resolved root. macOS's temporary folder is behind a link.
    let root = store.resolve_root(&repo).unwrap();
    std::fs::write(&outside, format!("{}\n", root.display())).unwrap();
    std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::create_dir_all(store.dir()).unwrap();
    std::os::unix::fs::symlink(&outside, store.marker_path(&repo).unwrap()).unwrap();
    assert!(store.trust(&repo).unwrap().already_trusted);
    assert_eq!(mode(&outside), 0o755);
}

#[test]
fn untrust_is_false_the_second_time() {
    let (_dir, store, repo) = store_and_repo();
    assert!(!store.untrust(&repo).unwrap());
    let marker = store.trust(&repo).unwrap().marker;
    assert!(store.untrust(&repo).unwrap());
    assert!(!marker.exists());
    assert!(!store.is_trusted(&repo).unwrap());
    assert!(!store.untrust(&repo).unwrap());
}

#[test]
fn a_blank_marker_is_no_grant() {
    let (_dir, store, repo) = store_and_repo();
    let marker = store.marker_path(&repo).unwrap();
    std::fs::create_dir_all(store.dir()).unwrap();
    std::fs::write(&marker, "  \nsecond\n").unwrap();
    assert!(!store.is_trusted(&repo).unwrap());
    assert!(store.list().unwrap().is_empty());
}

#[test]
fn list_is_sorted_and_ignores_temp_files_and_scope_folders() {
    let dir = tempfile::tempdir().unwrap();
    let store = TrustStore::at(dir.path().join("trusted"));
    assert!(store.list().unwrap().is_empty(), "a missing folder");
    let roots: Vec<PathBuf> = ["zeta", "alpha", "mid"]
        .iter()
        .map(|name| {
            let root = dir.path().join(name);
            std::fs::create_dir(&root).unwrap();
            store.trust(&root).unwrap().root
        })
        .collect();
    let alpha = store.marker_path(&roots[1]).unwrap();
    let name = alpha.file_name().unwrap().to_string_lossy().into_owned();
    // A temp file holding a root, a per-scope folder, and a copy under another name.
    std::fs::copy(&alpha, store.dir().join(".vfs-seam-0123456789ab.tmp")).unwrap();
    std::fs::create_dir(store.dir().join(format!("{name}.scopes"))).unwrap();
    std::fs::copy(&alpha, store.dir().join("old-repo")).unwrap();
    let mut expected = roots.clone();
    expected.sort();
    assert_eq!(store.list().unwrap(), expected);
}

#[test]
fn a_marker_written_in_the_typescript_format_is_a_grant() {
    let (_dir, store, repo) = store_and_repo();
    let root = std::fs::canonicalize(&repo).unwrap();
    let text = root.to_str().unwrap();
    // The name and content `@osdlc/trust-repo` writes: `<slug(basename)>-<sha256(root)[..16]>`,
    // holding the root and a newline.
    let hash: String = Sha256::digest(text.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect();
    std::fs::create_dir_all(store.dir()).unwrap();
    std::fs::write(
        store.dir().join(format!("repo-{hash}")),
        format!("{text}\n"),
    )
    .unwrap();
    assert!(store.is_trusted(&repo).unwrap());
    assert_eq!(store.list().unwrap(), vec![root.clone()]);
    assert!(store.trust(&repo).unwrap().already_trusted);
}

#[test]
fn a_relative_root_is_refused() {
    let (_dir, store, _repo) = store_and_repo();
    assert!(matches!(
        store.is_trusted(Path::new("rel")),
        Err(TrustError::Resolve { .. })
    ));
}

#[test]
fn gate_flag_false_is_off_without_reading_the_store() {
    let (_dir, store, repo) = store_and_repo();
    store.trust(&repo).unwrap();
    let gate = resolve_exec_gate(&store, &repo, true, Some(false)).unwrap();
    assert!(!gate.allow_exec);
    assert!(!gate.trusted);
    assert_eq!(gate.reason, GateReason::ConfiguredOff);
}

#[test]
fn gate_flag_true_allows_and_saves_nothing() {
    let (_dir, store, repo) = store_and_repo();
    let gate = resolve_exec_gate(&store, &repo, true, Some(true)).unwrap();
    assert!(gate.allow_exec);
    assert!(!gate.trusted);
    assert_eq!(gate.reason, GateReason::AllowedByFlag);
    assert!(!store.is_trusted(&repo).unwrap());
    assert!(!store.dir().exists());
}

#[test]
fn gate_flags_read_no_store() {
    // A store that cannot be read: its folder is a file.
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("not-a-folder");
    std::fs::write(&file, "").unwrap();
    let store = TrustStore::at(file);
    // Windows reports a path through a file as not found, which reads as no grant.
    #[cfg(unix)]
    assert!(matches!(
        resolve_exec_gate(&store, &dir.path().join("repo"), true, None),
        Err(TrustError::Io { .. })
    ));
    let allowed = resolve_exec_gate(&store, &dir.path().join("repo"), true, Some(true)).unwrap();
    assert!(allowed.allow_exec);
    assert_eq!(allowed.reason, GateReason::AllowedByFlag);
    let off = resolve_exec_gate(&store, &dir.path().join("repo"), true, Some(false)).unwrap();
    assert!(!off.allow_exec);
    assert_eq!(off.reason, GateReason::ConfiguredOff);
}

#[test]
fn gate_no_flag_untrusted_refuses() {
    let (_dir, store, repo) = store_and_repo();
    let gate = resolve_exec_gate(&store, &repo, true, None).unwrap();
    assert!(!gate.allow_exec);
    assert_eq!(gate.reason, GateReason::Untrusted);
}

#[test]
fn gate_no_flag_trusted_allows() {
    let (_dir, store, repo) = store_and_repo();
    let root = store.trust(&repo).unwrap().root;
    let gate = resolve_exec_gate(&store, &repo, true, None).unwrap();
    assert!(gate.allow_exec);
    assert!(gate.trusted);
    assert_eq!(gate.reason, GateReason::Allowed);
    assert_eq!(gate.root, root);
}

#[test]
fn gate_configured_false_refuses_a_trusted_root() {
    let (_dir, store, repo) = store_and_repo();
    store.trust(&repo).unwrap();
    let gate = resolve_exec_gate(&store, &repo, false, None).unwrap();
    assert!(!gate.allow_exec);
    assert!(gate.trusted);
    assert_eq!(gate.reason, GateReason::ConfiguredOff);
}

#[test]
fn withheld_hint_names_the_command_and_the_flag() {
    assert_eq!(
        withheld_hint("mytool", "trust", Some("--trust")),
        "this repository is not trusted — run \"mytool trust\" to trust it, or pass --trust for \
         this run only"
    );
    assert_eq!(
        withheld_hint("mytool", "trust", None),
        "this repository is not trusted — run \"mytool trust\" to trust it"
    );
}

/// Trusts a new folder `name` and checks that the store then finds, lists and removes it.
#[cfg(unix)]
fn check_a_repository_named(name: &std::ffi::OsStr) {
    let dir = tempfile::tempdir().unwrap();
    let store = TrustStore::at(dir.path().join("trusted"));
    let repo = dir.path().join(name);
    std::fs::create_dir(&repo).unwrap();
    assert!(!store.is_trusted(&repo).unwrap(), "{name:?}");
    let root = store.trust(&repo).unwrap().root;
    assert!(store.is_trusted(&repo).unwrap(), "{name:?}");
    assert!(store.trust(&repo).unwrap().already_trusted, "{name:?}");
    assert_eq!(store.list().unwrap(), [root], "{name:?}");
    assert!(store.untrust(&repo).unwrap(), "{name:?}");
    assert!(!store.is_trusted(&repo).unwrap(), "{name:?}");
    assert!(store.list().unwrap().is_empty(), "{name:?}");
}

#[cfg(unix)]
#[test]
fn a_root_with_whitespace_or_a_line_break_is_listed() {
    for name in [
        "app ", "app\t", "a\nb", "app\n", "app\r", "a\r\nb", "\n", " ",
    ] {
        check_a_repository_named(name.as_ref());
    }
}

/// Linux only: macOS refuses such a name.
#[cfg(target_os = "linux")]
#[test]
fn a_root_that_is_not_utf_8_is_listed() {
    use std::os::unix::ffi::OsStrExt;
    check_a_repository_named(std::ffi::OsStr::from_bytes(b"app\xff\n\xfe"));
}

/// A marker's name is at most 237 bytes, which leaves room for the 18 a temporary file adds.
#[test]
fn a_long_folder_name_is_cut_in_the_marker_name() {
    let root = |len: usize| abs(&["srv", &"y".repeat(len)]);
    assert_eq!(marker_name(&root(220)).len(), 237);
    // A name that fitted before the cut was added is kept, or its grant would be lost.
    assert!(marker_name(&root(220)).starts_with(&format!("{}-", "y".repeat(220))));
    assert_eq!(marker_name(&root(221)).len(), 237);
    assert_ne!(marker_name(&root(221)), marker_name(&root(222)));
}

/// Unix only: elsewhere the temporary folder and 255 characters can pass the path length limit.
#[cfg(unix)]
#[test]
fn a_repository_with_a_long_folder_name_can_be_trusted() {
    for len in [220, 221, 255] {
        check_a_repository_named("y".repeat(len).as_ref());
    }
}

#[test]
fn a_marker_that_does_not_hold_its_root_is_no_grant() {
    let (_dir, store, repo) = store_and_repo();
    let trusted = store.trust(&repo).unwrap();
    let root = trusted.root.to_str().unwrap();
    for text in [
        "x\n".to_owned(),
        format!("{root}x\n"),
        format!("{root} \n"),
        root[..root.len() - 1].to_owned(),
    ] {
        std::fs::write(&trusted.marker, &text).unwrap();
        assert!(!store.is_trusted(&repo).unwrap(), "{text:?}");
        assert!(store.list().unwrap().is_empty(), "{text:?}");
        assert!(!store.untrust(&repo).unwrap(), "{text:?}");
    }
    // Trusting again writes the marker anew.
    assert!(!store.trust(&repo).unwrap().already_trusted);
    assert!(store.is_trusted(&repo).unwrap());
}

#[test]
fn a_marker_edited_by_hand_still_counts() {
    let (_dir, store, repo) = store_and_repo();
    let trusted = store.trust(&repo).unwrap();
    let root = trusted.root.to_str().unwrap();
    for end in ["", "\r\n", "\nmy note\n", "\r\nmy note\r\n"] {
        std::fs::write(&trusted.marker, format!("{root}{end}")).unwrap();
        assert!(store.is_trusted(&repo).unwrap(), "{end:?}");
        assert_eq!(
            store.list().unwrap(),
            std::slice::from_ref(&trusted.root),
            "{end:?}"
        );
    }
}

/// `@osdlc/trust-repo` also keeps grants on a repository's name, which this crate cannot look up.
#[test]
fn list_leaves_out_a_grant_on_a_repository_key() {
    let (_dir, store, repo) = store_and_repo();
    let root = store.trust(&repo).unwrap().root;
    let key = "github.com/acme/api";
    let marker = store.dir().join(format!("api-{}", digest(key.as_bytes())));
    std::fs::write(&marker, format!("{key}\n")).unwrap();
    assert_eq!(store.list().unwrap(), [root]);
    assert!(marker.exists());
}

/// `list` opens only files named as markers, so another file cannot make it fail. A link to
/// itself cannot be read, whoever runs the test.
#[cfg(unix)]
#[test]
fn list_does_not_read_a_file_that_is_not_a_marker() {
    let (_dir, store, repo) = store_and_repo();
    let trusted = store.trust(&repo).unwrap();
    let link_to_itself = |name: &str| {
        let path = store.dir().join(name);
        std::os::unix::fs::symlink(&path, &path).unwrap();
        path
    };
    for name in [
        "notes",
        "repo-0123456789ABCDEF",
        "repo-0123",
        "-0123456789abcdef",
    ] {
        link_to_itself(name);
    }
    assert_eq!(store.list().unwrap(), [trusted.root]);
    // Not a name from above in lower case: that is the same file on macOS.
    let unreadable = link_to_itself("repo-fedcba9876543210");
    assert!(matches!(
        store.list(),
        Err(TrustError::Io { path, .. }) if path == unreadable
    ));
}

#[cfg(unix)]
#[test]
fn store_dir_expands_a_tilde_before_two_slashes() {
    assert_eq!(
        trust_store_dir(
            "t",
            &vars(&[("XDG_STATE_HOME", "~//st")]),
            Path::new("/home/u")
        ),
        Path::new("/home/u/st/t/trusted")
    );
}

/// Makes `good`, and an untrusted `bad` whose folders go deeper than `PATH_MAX`. The kernel opens
/// `bad/evil` as a folder inside `bad`, though its links read as text name `good`, and
/// `bad/s/s/s/out` as `good`. Returns the real path of the folder that holds both.
#[cfg(target_os = "linux")]
fn folders_deeper_than_path_max(dir: &Path) -> PathBuf {
    let base = std::fs::canonicalize(dir).unwrap();
    std::fs::create_dir(base.join("good")).unwrap();
    std::fs::create_dir(base.join("bad")).unwrap();
    let script = r#"set -e; top=$PWD; d=$(printf 'd%.0s' $(seq 200)); up=$(printf '../%.0s' $(seq 26))
for i in 1 2 3; do mkdir -p $d/$d/$d/$d/$d/$d/$d/$d; ln -s $d/$d/$d/$d/$d/$d/$d/$d s; cd -P s; done
ln -s "$top/../good" out; mkdir -p in/x/y; ln -s in/x/y hop
cd "$top"; mkdir $d/good; ln -s s/s/s/hop/"$up"good evil"#;
    let made = std::process::Command::new("bash")
        .args(["-c", script])
        .current_dir(base.join("bad"))
        .status();
    assert!(made.unwrap().success());
    let id = |path: &str| {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(base.join(path)).unwrap().ino()
    };
    assert_eq!(id("bad/evil"), id(&format!("bad/{}/good", "d".repeat(200))));
    assert_eq!(id("bad/s/s/s/out"), id("good"));
    base
}

#[cfg(target_os = "linux")]
#[test]
fn a_root_whose_real_path_is_too_long_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let base = folders_deeper_than_path_max(dir.path());
    let store = TrustStore::at(base.join("store"));
    store.trust(&base.join("good")).unwrap();
    let typed = format!("bad/s/s/s/hop/{}good", "../".repeat(26));
    for root in ["bad/evil", &typed, "bad/s/s/s"] {
        let root = base.join(root);
        assert!(root.is_dir());
        for answer in [store.is_trusted(&root), store.untrust(&root)] {
            assert!(
                matches!(answer, Err(TrustError::Resolve { .. })),
                "{root:?}"
            );
        }
        assert!(matches!(
            store.trust(&root),
            Err(TrustError::Resolve { .. })
        ));
        assert!(matches!(
            resolve_exec_gate(&store, &root, true, None),
            Err(TrustError::Resolve { .. })
        ));
    }
    assert!(store.is_trusted(&base.join("good")).unwrap());
    assert!(!store.is_trusted(&base.join("bad")).unwrap());
}

/// Nothing in the store is a grant for `root`, and none can be written there.
fn refused_inside(store: &TrustStore, root: &Path) -> bool {
    let gate = resolve_exec_gate(store, root, true, None).unwrap();
    let refused = matches!(store.trust(root), Err(TrustError::StoreInRepository { .. }));
    refused && !store.is_trusted(root).unwrap() && gate.reason == GateReason::Untrusted
}

#[test]
fn a_store_inside_the_repository_is_refused() {
    let (dir, _, repo) = store_and_repo();
    for inside in [repo.join(".t"), repo.join("deep/new/trusted"), repo.clone()] {
        let store = TrustStore::at(inside.clone());
        assert!(refused_inside(&store, &repo));
        match store.trust(&repo) {
            Err(TrustError::StoreInRepository { store: at, root }) => {
                assert_eq!(at, inside);
                assert_eq!(root, store.resolve_root(&repo).unwrap());
            }
            other => panic!("{other:?}"),
        }
        assert!(
            resolve_exec_gate(&store, &repo, true, Some(true))
                .unwrap()
                .allow_exec
        );
        // Another repository's grant is not this folder's to write.
        assert!(!store.is_trusted(&dir.path().join("other")).unwrap());
    }
    for outside in [dir.path().join("repo-state"), repo.join("../state2")] {
        let store = TrustStore::at(outside);
        store.trust(&repo).unwrap();
        assert!(store.is_trusted(&repo).unwrap());
    }
}

#[test]
fn a_grant_in_a_store_inside_the_repository_can_be_removed() {
    let (_dir, store, repo) = store_and_repo();
    let from = store.trust(&repo).unwrap().marker;
    let inside = TrustStore::at(repo.join(".t"));
    std::fs::create_dir(inside.dir()).unwrap();
    std::fs::copy(&from, inside.dir().join(from.file_name().unwrap())).unwrap();
    assert!(refused_inside(&inside, &repo));
    assert!(inside.untrust(&repo).unwrap());
    assert!(inside.list().unwrap().is_empty());
}

#[cfg(unix)]
#[test]
fn a_store_that_links_into_or_out_of_the_repository_is_refused() {
    let (dir, _, repo) = store_and_repo();
    let link = |to: &Path, at: &Path| std::os::unix::fs::symlink(to, at).unwrap();
    std::fs::create_dir(repo.join("state")).unwrap();
    std::fs::create_dir(dir.path().join("away")).unwrap();
    link(&repo.join("state"), &dir.path().join("link"));
    link(&dir.path().join("away"), &repo.join("out"));
    link(Path::new("repo/out"), &dir.path().join("through"));
    for at in ["link", "repo/out", "through"] {
        let store = TrustStore::at(dir.path().join(at).join("trusted"));
        assert!(refused_inside(&store, &repo), "{at}");
    }
}

/// A main checkout and a worktree, with the files `git worktree add` writes, and the worktree's
/// own git folder.
fn main_and_worktree(base: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let (main, worktree) = (base.join("main"), base.join("wt"));
    let own = main.join(".git/worktrees/wt");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::create_dir(&worktree).unwrap();
    let write = |file: PathBuf, text: String| std::fs::write(file, text).unwrap();
    write(
        worktree.join(".git"),
        format!("gitdir: {}\n", own.display()),
    );
    write(own.join("commondir"), "../..\n".to_owned());
    write(
        own.join("gitdir"),
        format!("{}\n", worktree.join(".git").display()),
    );
    (main, worktree, own)
}

#[test]
fn a_registered_worktree_shares_only_when_the_store_opts_in() {
    let (dir, store, _) = store_and_repo();
    let (main, worktree, _) = main_and_worktree(dir.path());
    let shared = store.clone().share_with_worktrees();
    store.trust(&main).unwrap();
    assert!(!store.is_trusted(&worktree).unwrap());
    assert!(shared.is_trusted(&worktree).unwrap());
    assert!(
        resolve_exec_gate(&shared, &worktree, true, None)
            .unwrap()
            .allow_exec
    );

    // Removed, and given again, from the worktree.
    assert!(shared.untrust(&worktree).unwrap());
    assert!(!shared.is_trusted(&main).unwrap());
    let given = shared.trust(&worktree).unwrap();
    assert_eq!(given.root, shared.resolve_root(&main).unwrap());
    assert_eq!(given.marker, shared.marker_path(&worktree).unwrap());

    // A grant of the worktree's own, from before, counts, and `untrust` removes both.
    store.trust(&worktree).unwrap();
    assert!(shared.untrust(&worktree).unwrap());
    assert!(store.list().unwrap().is_empty());
}

#[test]
fn a_folder_its_main_checkout_has_not_registered_shares_nothing() {
    let (dir, store, _) = store_and_repo();
    let (main, worktree, own) = main_and_worktree(dir.path());
    let shared = store.share_with_worktrees();
    shared.trust(&main).unwrap();

    // The worktree's `.git` file, copied to another folder.
    let folder = dir.path().join("claims");
    std::fs::create_dir(&folder).unwrap();
    let dot_git = folder.join(".git");
    std::fs::copy(worktree.join(".git"), &dot_git).unwrap();
    assert!(!shared.is_trusted(&folder).unwrap());
    for text in [
        format!("gitdir: {}\n", main.join(".git").display()),
        "gitdir: \n".to_owned(),
        "nonsense".to_owned(),
    ] {
        std::fs::write(&dot_git, &text).unwrap();
        assert!(!shared.is_trusted(&folder).unwrap(), "{text}");
    }
    // A registration of its own that names the main checkout as the common folder.
    let fake = folder.join("x/.git/worktrees/wt");
    std::fs::create_dir_all(&fake).unwrap();
    std::fs::write(fake.join("gitdir"), dot_git.to_str().unwrap()).unwrap();
    std::fs::write(fake.join("commondir"), main.join(".git").to_str().unwrap()).unwrap();
    std::fs::write(&dot_git, format!("gitdir: {}\n", fake.display())).unwrap();
    assert!(!shared.is_trusted(&folder).unwrap());

    #[cfg(unix)]
    {
        let inner = worktree.join("unpacked");
        std::fs::create_dir(&inner).unwrap();
        std::os::unix::fs::symlink("../.git", inner.join(".git")).unwrap();
        assert!(!shared.is_trusted(&inner).unwrap());
    }

    // Relative paths, as `worktree.useRelativePaths` writes them.
    std::fs::write(own.join("gitdir"), "../../../../wt/.git\n").unwrap();
    std::fs::write(worktree.join(".git"), "gitdir: ../main/.git/worktrees/wt\n").unwrap();
    assert!(shared.is_trusted(&worktree).unwrap());
    // Git has forgotten the worktree.
    std::fs::remove_dir_all(&own).unwrap();
    assert!(!shared.is_trusted(&worktree).unwrap());
}

#[test]
fn a_store_inside_a_worktree_or_its_main_checkout_is_refused() {
    let (dir, _, _) = store_and_repo();
    let (main, worktree, _) = main_and_worktree(dir.path());
    for inside in [worktree.join(".t"), main.join(".t")] {
        let store = TrustStore::at(inside).share_with_worktrees();
        assert!(refused_inside(&store, &worktree));
    }
}
