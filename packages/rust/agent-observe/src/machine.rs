//! Which machine wrote a line or launched a session, and who started it
//! there. A store can be shared between machines, and only this machine's
//! records say anything about live processes, so every record and envelope
//! carries a stable machine id.

use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, OnceLock};
use std::time::Duration;

use command_seam::{CommandRunner, RunOptions, SpawnRunner, args, which_absolute};
use regex::Regex;
use sha2::{Digest, Sha256};

use crate::env::{EnvSource, ProcessEnv};
use crate::envelope::read_tag;
use crate::js;
use crate::platform::Platform;

/// The launching process's [`machine_id`], passed down so a child reads it
/// instead of probing the platform again. This matters for hook processes,
/// which start once per tool call. When it is absent, `machine_id()` probes.
/// Writers also set `SDLC_MACHINE_ID`; readers accept either.
pub const MACHINE_ENV_VAR: &str = "OBSERVE_MACHINE_ID";

/// What [`derive_machine_id`] reads to tell machines apart. A test passes its
/// own so it never touches the real platform.
pub trait MachineProbe {
    /// The platform to probe as.
    fn platform(&self) -> Platform;
    /// A file's text, or `None` when unreadable.
    fn read_file(&self, path: &Path) -> Option<String>;
    /// A command's stdout, or `None` when it failed.
    fn run(&self, argv: &[&str]) -> Option<String>;
    /// The machine's hostname, the fallback.
    fn hostname(&self) -> String;
}

/// The probe of this machine: the real platform, files, commands and
/// hostname. A command runs only from an absolute `PATH` entry, with a
/// 5-second limit, since the working directory may be a repository.
#[derive(Debug, Clone, Copy, Default)]
pub struct LiveMachineProbe;

impl MachineProbe for LiveMachineProbe {
    fn platform(&self) -> Platform {
        Platform::current()
    }

    fn read_file(&self, path: &Path) -> Option<String> {
        fs::read(path)
            .ok()
            .map(|b| String::from_utf8_lossy(&b).into_owned())
    }

    fn run(&self, argv: &[&str]) -> Option<String> {
        run_absolute(argv)
    }

    fn hostname(&self) -> String {
        hostname()
    }
}

/// Runs `argv` with its program found only on an absolute `PATH` entry: its
/// stdout when it exits 0. It runs in the working directory, or in `/` when
/// that is gone (a removed worktree). The commands this crate runs so do not
/// depend on it.
fn run_absolute(argv: &[&str]) -> Option<String> {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    run_absolute_in(argv, &cwd)
}

fn run_absolute_in(argv: &[&str], cwd: &Path) -> Option<String> {
    let (program, rest) = argv.split_first()?;
    let path = std::env::var_os("PATH");
    let binary = which_absolute(program, path.as_deref())?;
    let result = SpawnRunner::new(binary).run(
        &args(rest.iter().copied()),
        &RunOptions::in_dir(cwd).timeout(Duration::from_secs(5)),
    );
    (result.exit_code() == Some(0)).then(|| result.stdout_lossy().into_owned())
}

/// The machine's readable name, as Node's `os.hostname()` reads it: the
/// `uname` node name on Unix, and on Windows the output of `hostname`, else
/// `COMPUTERNAME`.
pub fn hostname() -> String {
    #[cfg(unix)]
    {
        rustix::system::uname()
            .nodename()
            .to_string_lossy()
            .into_owned()
    }
    #[cfg(not(unix))]
    {
        run_absolute(&["hostname"])
            .map(|s| js::js_trim(&s).to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| std::env::var("COMPUTERNAME").ok())
            .unwrap_or_default()
    }
}

fn clean(v: Option<&str>) -> Option<String> {
    v.map(js::js_trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

static IOREG_UUID: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used, reason = "a fixed pattern")]
    Regex::new(&format!(
        r#""IOPlatformUUID"[{ws}]*=[{ws}]*"([^"]+)""#,
        ws = js::WS
    ))
    .unwrap()
});

static MACHINE_GUID: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used, reason = "a fixed pattern")]
    Regex::new(&format!(
        r"(?i-u:machineguid)[{ws}]+(?i-u:reg_sz)[{ws}]+([^{ws}]+)",
        ws = js::WS
    ))
    .unwrap()
});

/// What systemd writes in the machine-id file of a system image whose id is
/// set on first boot. It is the same on every machine, so it is no id.
const UNINITIALIZED: &str = "uninitialized";

/// The platform's own machine UUID, or `None` when it cannot be read.
fn platform_uuid(probe: &(impl MachineProbe + ?Sized)) -> Option<String> {
    match probe.platform() {
        Platform::MacOs => {
            let out = probe.run(&["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"])?;
            clean(
                IOREG_UUID
                    .captures(&out)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str()),
            )
        }
        Platform::Linux => ["/etc/machine-id", "/var/lib/dbus/machine-id"]
            .iter()
            .find_map(|path| {
                clean(probe.read_file(Path::new(path)).as_deref()).filter(|id| id != UNINITIALIZED)
            }),
        Platform::Windows => {
            let out = probe.run(&[
                "reg",
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid",
            ])?;
            clean(
                MACHINE_GUID
                    .captures(&out)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str()),
            )
        }
        Platform::Other => None,
    }
}

fn sha256_hex16(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// The stable id for the machine `probe` describes: `m-` plus the first 16
/// hex characters of `sha256("sdlc-machine:" + platformUuid)`. The platform
/// UUID (macOS `IOPlatformUUID`, Linux `/etc/machine-id`, Windows
/// `MachineGuid`) is a hardware identifier, so only this derived id is ever
/// written down. A machine whose UUID cannot be read hashes its hostname the
/// same way, with a different seed so the two never collide. The seeds are
/// part of the format, shared with the TypeScript twin.
pub fn derive_machine_id(probe: &(impl MachineProbe + ?Sized)) -> String {
    derive(probe).0
}

/// The id, and whether it came from the platform UUID rather than the hostname.
fn derive(probe: &(impl MachineProbe + ?Sized)) -> (String, bool) {
    let uuid = platform_uuid(probe);
    let id = match &uuid {
        Some(uuid) => id_of_uuid(uuid),
        None => format!(
            "m-{}",
            sha256_hex16(&format!("sdlc-machine-host:{}", probe.hostname()))
        ),
    };
    (id, uuid.is_some())
}

fn id_of_uuid(uuid: &str) -> String {
    format!("m-{}", sha256_hex16(&format!("sdlc-machine:{uuid}")))
}

fn is_machine_id(text: &str) -> bool {
    text.len() == 18
        && text.starts_with("m-")
        && text[2..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Where [`resolve_machine_id`] keeps the derived id: `sdlc/machine-id` under
/// the XDG cache home, `$XDG_CACHE_HOME` or `<home>/.cache`, on every
/// platform, as `tiered-dirs`' `BaseDirs::xdg` resolves it. A relative
/// `$XDG_CACHE_HOME` is ignored, as the XDG spec says. With no absolute home
/// and no absolute `$XDG_CACHE_HOME` there is no cache: either would put the
/// file under whatever directory the process runs in.
///
/// Internal in the TypeScript twin; public here so the conformance suite can
/// run it. Pass [`ProcessEnv`] and [`tiered_dirs::home_dir`] for this process.
pub fn machine_id_cache_path(
    env: &(impl EnvSource + ?Sized),
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    let home = home.filter(|h| h.is_absolute()).unwrap_or_default();
    let dirs = tiered_dirs::BaseDirs::xdg(&home, |name| env.var(name).map(OsString::from));
    let cache = dirs.get(tiered_dirs::Home::Cache);
    cache
        .is_absolute()
        .then(|| cache.join("sdlc").join("machine-id"))
}

/// A digest of the hostname, written next to the cached id. A home directory
/// can be shared between machines, and so can the cache in it; without this
/// key a second machine would read the first one's id. Hashed, like the id,
/// so the file never names the host.
fn cache_host_key(probe: &(impl MachineProbe + ?Sized)) -> String {
    sha256_hex16(&format!("machine-cache-host:{}", probe.hostname()))
}

/// The machine's id: the id in the file at `cache_path` when it holds one
/// written on this host, else [`derive_machine_id`], which is then written
/// there (mode 0600 on Unix) with this host's key. This way only the first
/// command probes the platform. The file holds only the derived id and a hash
/// of the hostname, never the hardware UUID. An id derived from the hostname,
/// because the UUID could not be read, is not written: one failed probe would
/// otherwise change the machine's id for good. A cache written by another
/// host, in the older id-only form, or with the id that `uninitialized` in
/// `/etc/machine-id` used to give, is not read, and is rewritten once there is
/// an id to write. A failed write is ignored.
///
/// Internal in the TypeScript twin; public here so the conformance suite can
/// run it.
pub fn resolve_machine_id(
    probe: &(impl MachineProbe + ?Sized),
    cache_path: Option<&Path>,
) -> String {
    let host_key = cache_path
        .map(|_| cache_host_key(probe))
        .unwrap_or_default();
    if let Some(path) = cache_path
        && let Ok(bytes) = fs::read(path)
    {
        let text = String::from_utf8_lossy(&bytes);
        let mut words = text.split(js::is_js_whitespace).filter(|w| !w.is_empty());
        let cached = words.next();
        let key = words.next();
        if let Some(cached) = cached.filter(|c| is_machine_id(c) && *c != id_of_uuid(UNINITIALIZED))
            && key == Some(host_key.as_str())
        {
            return cached.to_string();
        }
    }
    let (id, from_uuid) = derive(probe);
    if let Some(path) = cache_path.filter(|_| from_uuid) {
        // An unwritable cache only costs the next probe.
        let _ = write_cache(path, &format!("{id} {host_key}\n"));
    }
    id
}

fn write_cache(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)?.write_all(content.as_bytes())
}

static MACHINE_ID: OnceLock<String> = OnceLock::new();

/// This machine's id, as a record's `machine` and an envelope's `writer`.
/// Stable across hostname changes.
///
/// It has side effects. It computes the id once per process. The first call
/// reads [`MACHINE_ENV_VAR`] (or its legacy `SDLC_MACHINE_ID`). When that is
/// unset or blank, it reads the cache file `$XDG_CACHE_HOME/sdlc/machine-id`
/// (default `~/.cache/sdlc/machine-id`). When the cache holds no id written
/// on this host, it probes the platform (it runs `ioreg` on macOS or `reg` on
/// Windows, and reads `/etc/machine-id` on Linux) and writes the cache file,
/// unless the probe failed and the id is the hostname's.
/// Later calls return the same value. Functions that would call it take an
/// optional machine id, so a caller can avoid the call.
pub fn machine_id() -> String {
    MACHINE_ID
        .get_or_init(|| {
            read_tag(&ProcessEnv, MACHINE_ENV_VAR)
                .map(|v| js::js_trim(&v).to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| {
                    let cache = machine_id_cache_path(&ProcessEnv, tiered_dirs::home_dir());
                    resolve_machine_id(&LiveMachineProbe, cache.as_deref())
                })
        })
        .clone()
}

/// Whether a record whose `machine` is `record_machine` was launched by
/// `machine` (`None`: this machine's [`machine_id`], with its side effects).
/// Liveness checks consider only these records. Another machine's records are
/// history.
pub fn is_this_machine(record_machine: &str, machine: Option<&str>) -> bool {
    match machine {
        Some(m) => record_machine == m,
        None => record_machine == machine_id(),
    }
}

/// Who started something and where: recorded at session launch and at the
/// start of a run.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Originator {
    /// The git `user.name` in the launch directory, else the OS login. `None`
    /// when neither could be read or identity is not captured.
    pub started_by: Option<String>,
    /// The machine's readable name. The derived [`machine_id`] is still its
    /// identity. Absent when identity is not captured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hostname: Option<String>,
    /// The IANA zone the machine's clock is set to, such as `Europe/Berlin`.
    pub tz: String,
}

/// What [`resolve_originator_with`] reads. A test passes its own so it never
/// touches the real machine.
pub trait OriginatorProbe {
    /// `git config user.name` as run in `cwd`; `None` when unset or git failed.
    fn git_user_name(&self, cwd: &Path) -> Option<String>;
    /// The OS login name; `None` when it cannot be read.
    fn os_user(&self) -> Option<String>;
    /// The machine's readable name.
    fn hostname(&self) -> String;
    /// The IANA time zone of the machine's clock.
    fn tz(&self) -> String;
}

/// The probe of this machine. `git` runs only from an absolute `PATH` entry,
/// in `cwd`, with a 5-second limit. The OS login is read from `USER`, else
/// `LOGNAME`, else `USERNAME` (Node asks the OS account database, which needs
/// `unsafe` code here). The zone is the system's IANA zone, else `UTC`.
#[derive(Debug, Clone, Copy, Default)]
pub struct LiveOriginatorProbe;

impl OriginatorProbe for LiveOriginatorProbe {
    fn git_user_name(&self, cwd: &Path) -> Option<String> {
        run_absolute_in(&["git", "config", "user.name"], cwd)
    }

    fn os_user(&self) -> Option<String> {
        ["USER", "LOGNAME", "USERNAME"]
            .iter()
            .find_map(|name| std::env::var(name).ok().filter(|v| !v.is_empty()))
    }

    fn hostname(&self) -> String {
        hostname()
    }

    fn tz(&self) -> String {
        jiff::tz::TimeZone::try_system()
            .ok()
            .and_then(|tz| tz.iana_name().map(str::to_string))
            .unwrap_or_else(|| "UTC".to_string())
    }
}

/// Who is launching from `cwd`, read from this machine: see
/// [`resolve_originator_with`] and [`LiveOriginatorProbe`].
pub fn resolve_originator(cwd: &Path, identity: bool) -> Originator {
    resolve_originator_with(cwd, &LiveOriginatorProbe, identity)
}

/// Who is launching from `cwd`: git `user.name`, falling back to the OS
/// login. With `identity` false, neither the person nor the machine's name is
/// read: `started_by` is `None`, `hostname` is absent, and only the time zone
/// is reported.
pub fn resolve_originator_with(
    cwd: &Path,
    probe: &(impl OriginatorProbe + ?Sized),
    identity: bool,
) -> Originator {
    if !identity {
        return Originator {
            started_by: None,
            hostname: None,
            tz: probe.tz(),
        };
    }
    Originator {
        started_by: clean(probe.git_user_name(cwd).as_deref())
            .or_else(|| clean(probe.os_user().as_deref())),
        hostname: Some(probe.hostname()),
        tz: probe.tz(),
    }
}
