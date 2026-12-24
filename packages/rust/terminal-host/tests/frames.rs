//! The codec against the golden vectors in `tests/fixtures/frames.json`, which
//! the TypeScript client also reads. Regenerate with `UPDATE_FIXTURES=1`.
#![cfg(unix)]

use serde::{Deserialize, Serialize};
use terminal_host::frame::{Body, Frame, FrameError, from_hex, kind, to_hex};

#[derive(Serialize, Deserialize)]
struct Vector {
    name: String,
    frame: Frame,
    hex: String,
}

fn cases() -> Vec<(&'static str, Frame)> {
    let f = Frame::new;
    vec![
        (
            "output",
            f(
                0,
                Body::Output {
                    data: b"hi\r\n".to_vec(),
                },
            ),
        ),
        (
            "output-empty-high-seq",
            f(0x0102_0304_0506_0708, Body::Output { data: vec![] }),
        ),
        (
            "output-binary",
            f(
                5,
                Body::Output {
                    data: vec![0x00, 0x1b, 0xff],
                },
            ),
        ),
        (
            "exit-code",
            f(
                42,
                Body::Exit {
                    code: Some(0),
                    signal: None,
                },
            ),
        ),
        (
            "exit-signal",
            f(
                42,
                Body::Exit {
                    code: Some(129),
                    signal: Some("Hangup".into()),
                },
            ),
        ),
        (
            "exit-unknown",
            f(
                1,
                Body::Exit {
                    code: None,
                    signal: None,
                },
            ),
        ),
        (
            "resized",
            f(
                7,
                Body::Resized {
                    cols: 120,
                    rows: 40,
                },
            ),
        ),
        (
            "title",
            f(
                8,
                Body::Title {
                    title: "vim: caf\u{e9}".into(),
                },
            ),
        ),
        (
            "cwd",
            f(
                9,
                Body::Cwd {
                    path: "/Users/a b/dir".into(),
                },
            ),
        ),
        ("command-started", f(10, Body::CommandStarted)),
        (
            "command-finished",
            f(11, Body::CommandFinished { exit: Some(-1) }),
        ),
        (
            "command-finished-unknown",
            f(11, Body::CommandFinished { exit: None }),
        ),
        ("bell", f(12, Body::Bell)),
        (
            "input",
            f(
                0,
                Body::Input {
                    data: b"ls\r".to_vec(),
                },
            ),
        ),
        ("resize", f(0, Body::Resize { cols: 80, rows: 24 })),
        ("ack", f(0, Body::Ack { bytes: 5000 })),
    ]
}

fn fixture_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/frames.json")
}

#[test]
fn golden_vectors_encode_and_decode() {
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        let v: Vec<_> = cases()
            .into_iter()
            .map(|(name, frame)| Vector {
                name: name.into(),
                hex: to_hex(&frame.encode()),
                frame,
            })
            .collect();
        let json = serde_json::to_string_pretty(&v).unwrap() + "\n";
        std::fs::write(fixture_path(), json).unwrap();
    }
    let on_disk: Vec<Vector> =
        serde_json::from_str(&std::fs::read_to_string(fixture_path()).unwrap()).unwrap();
    assert_eq!(on_disk.len(), cases().len(), "run with UPDATE_FIXTURES=1");
    for (v, (name, frame)) in on_disk.iter().zip(cases()) {
        assert_eq!(v.name, name);
        assert_eq!(v.frame, frame, "{name}");
        assert_eq!(v.hex, to_hex(&frame.encode()), "{name} encode");
        assert_eq!(
            Frame::decode(&from_hex(&v.hex).unwrap()).unwrap(),
            frame,
            "{name} decode"
        );
    }
}

#[test]
fn hex_with_anything_but_digits_is_refused() {
    assert_eq!(from_hex("0aFF"), Some(vec![0x0a, 0xff]));
    for bad in ["0", "0g", "+1", "\u{e9}"] {
        assert_eq!(from_hex(bad), None, "{bad}");
    }
}

#[test]
fn malformed_frames_are_rejected() {
    assert_eq!(Frame::decode(&[1, 0, 0]), Err(FrameError::Short(3)));
    let mut bad = vec![0x7f];
    bad.extend_from_slice(&[0; 8]);
    assert_eq!(Frame::decode(&bad), Err(FrameError::UnknownType(0x7f)));
    let mut short_resize = vec![kind::RESIZE];
    short_resize.extend_from_slice(&[0; 8]);
    short_resize.push(1);
    assert!(matches!(
        Frame::decode(&short_resize),
        Err(FrameError::PayloadLen { .. })
    ));
    let mut bad_title = vec![kind::TITLE];
    bad_title.extend_from_slice(&[0; 8]);
    bad_title.push(0xff);
    assert_eq!(
        Frame::decode(&bad_title),
        Err(FrameError::NotUtf8(kind::TITLE))
    );
}
