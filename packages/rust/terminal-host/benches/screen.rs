//! Screen-model throughput against the PTY read rate.
//!
//! `pty_read` is the baseline: `cat` of a 100 MB log through a `portable-pty` pair, read to EOF.
//! `alacritty_feed` feeds the bytes that read produced (so the PTY's `\n` to `\r\n` rewrite is
//! included) in 64 KiB flushes. The xterm.js parse rate is not
//! measured here.

#[cfg(unix)]
mod imp {

    use std::hint::black_box;
    use std::io::{Read, Write};
    use std::time::Duration;

    use criterion::{Criterion, Throughput, criterion_group};
    use portable_pty::{CommandBuilder, PtySize, native_pty_system};
    use terminal_host::{AlacrittyScreen, ScreenSnapshot};

    const TARGET: usize = 100 * 1000 * 1000;
    const CHUNK: usize = 64 * 1024;

    /// About 100 MB of colored log lines, the shape of real build or test output.
    fn log_file() -> tempfile::NamedTempFile {
        let mut f = tempfile::NamedTempFile::new().expect("temp file");
        let mut w = std::io::BufWriter::new(f.as_file_mut());
        let mut written = 0;
        let mut i: u64 = 0;
        while written < TARGET {
            let line = format!(
                "\x1b[2m2026-10-27T10:{:02}:{:02}Z\x1b[0m \x1b[3{}m{:>5}\x1b[0m request id={} path=/api/v1/items/{} status=200 \x1b[1mms={}\x1b[0m\n",
                (i / 60) % 60,
                i % 60,
                1 + i % 6,
                ["INFO", "WARN", "DEBUG", "ERROR"][(i % 4) as usize],
                i,
                i * 7 % 9973,
                i % 97,
            );
            w.write_all(line.as_bytes()).expect("write");
            written += line.len();
            i += 1;
        }
        w.flush().expect("flush");
        drop(w);
        f
    }

    /// Run `cat path` on a PTY and hand each read to `sink`; returns bytes read.
    fn read_pty(path: &std::path::Path, mut sink: impl FnMut(&[u8])) -> usize {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let mut cmd = CommandBuilder::new("cat");
        cmd.arg(path);
        let mut child = pair.slave.spawn_command(cmd).expect("spawn cat");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let mut buf = vec![0u8; CHUNK];
        let mut total = 0;
        // EOF or EIO once the child has exited and its output is drained.
        while let Ok(n @ 1..) = reader.read(&mut buf) {
            sink(&buf[..n]);
            total += n;
        }
        child.wait().expect("wait");
        total
    }

    fn bench(c: &mut Criterion) {
        let file = log_file();
        let mut captured = Vec::with_capacity(TARGET + TARGET / 10);
        read_pty(file.path(), |b| captured.extend_from_slice(b));

        let mut g = c.benchmark_group("screen");
        g.sample_size(10)
            .warm_up_time(Duration::from_secs(1))
            .measurement_time(Duration::from_secs(10))
            .throughput(Throughput::Bytes(captured.len() as u64));

        g.bench_function("pty_read", |b| {
            b.iter(|| {
                black_box(read_pty(file.path(), |s| {
                    black_box(s);
                }))
            })
        });
        g.bench_function("alacritty_feed", |b| {
            b.iter(|| {
                let mut m = AlacrittyScreen::new(80, 24);
                for chunk in captured.chunks(CHUNK) {
                    m.feed(chunk);
                }
                black_box(m.snapshot())
            })
        });
        g.finish();
    }

    criterion_group!(benches, bench);
}

#[cfg(unix)]
criterion::criterion_main!(imp::benches);

/// The bench needs a Unix pseudo-terminal; elsewhere it builds and does nothing.
#[cfg(not(unix))]
fn main() {}
