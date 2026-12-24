//! [`InProcessHost`]: PTYs inside the embedding application's own process.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};

use crate::policy::{AllowAll, EnvPolicy, InheritEnv, ResolvedSpawn, SpawnPolicy};
use crate::profile::{Profile, detect_profiles};
use crate::screen::{AlacrittyScreen, ScreenFactory};
use crate::session::{self, Session};
use crate::stats::Stats;
use crate::{
    AttachInfo, AttachmentId, FrameSink, HostError, SessionHost, SessionId, SessionInfo,
    SpawnRequest,
};

/// Used when a request gives no size; a view sends its real size when it attaches.
const DEFAULT_SIZE: (u16, u16) = (80, 24);

/// Host-wide settings. Start from [`HostConfig::default`] and set what differs, with the
/// `with_*` methods or by assigning the fields.
#[non_exhaustive]
pub struct HostConfig {
    /// `TERM_PROGRAM` in every child, unless the profile or request `env` sets it.
    pub term_program: String,
    /// How long a close waits after SIGHUP before SIGKILL.
    pub sigkill_timeout: Duration,
    /// Filters each child's environment, last.
    pub env_policy: Arc<dyn EnvPolicy>,
    /// Allows or refuses each spawn.
    pub spawn_policy: Arc<dyn SpawnPolicy>,
    /// Added to the detected profiles, replacing any with the same id.
    pub extra_profiles: Vec<Profile>,
    /// Where a session starts when the request names no cwd, or one that is
    /// not a directory; `$HOME` when `None`. A headless host sets it to its working folder.
    pub default_cwd: Option<PathBuf>,
    /// Makes each session's screen model; see [`crate::screen`].
    pub screen: ScreenFactory,
}

impl HostConfig {
    /// Sets `TERM_PROGRAM` for every child.
    #[must_use]
    pub fn with_term_program(mut self, name: impl Into<String>) -> Self {
        self.term_program = name.into();
        self
    }

    /// Sets how long a close waits after SIGHUP before SIGKILL.
    #[must_use]
    pub fn with_sigkill_timeout(mut self, timeout: Duration) -> Self {
        self.sigkill_timeout = timeout;
        self
    }

    /// Sets the environment filter.
    #[must_use]
    pub fn with_env_policy(mut self, policy: Arc<dyn EnvPolicy>) -> Self {
        self.env_policy = policy;
        self
    }

    /// Sets the spawn policy.
    #[must_use]
    pub fn with_spawn_policy(mut self, policy: Arc<dyn SpawnPolicy>) -> Self {
        self.spawn_policy = policy;
        self
    }

    /// Sets the profiles added to the detected ones.
    #[must_use]
    pub fn with_extra_profiles(mut self, profiles: Vec<Profile>) -> Self {
        self.extra_profiles = profiles;
        self
    }

    /// Sets where a session starts when its request names no directory.
    #[must_use]
    pub fn with_default_cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.default_cwd = Some(cwd.into());
        self
    }

    /// Sets the screen model factory.
    #[must_use]
    pub fn with_screen(mut self, screen: ScreenFactory) -> Self {
        self.screen = screen;
        self
    }
}

impl Default for HostConfig {
    fn default() -> Self {
        Self {
            term_program: "terminal-host".into(),
            sigkill_timeout: Duration::from_secs(2),
            env_policy: Arc::new(InheritEnv),
            spawn_policy: Arc::new(AllowAll),
            extra_profiles: Vec::new(),
            default_cwd: None,
            screen: AlacrittyScreen::factory(),
        }
    }
}

/// Runs sessions in this process. Dropping the host SIGKILLs every session.
///
/// ```
/// use std::time::Duration;
/// use terminal_host::{HostConfig, InProcessHost};
///
/// let config = HostConfig::default()
///     .with_term_program("my-app")
///     .with_sigkill_timeout(Duration::from_secs(1));
/// let _host = InProcessHost::new(config);
/// ```
pub struct InProcessHost {
    cfg: HostConfig,
    sessions: Mutex<HashMap<SessionId, Arc<Session>>>,
    next_session: AtomicU64,
    next_attachment: AtomicU64,
}

impl InProcessHost {
    /// A host with no sessions.
    #[must_use]
    pub fn new(cfg: HostConfig) -> Self {
        Self {
            cfg,
            sessions: Mutex::new(HashMap::new()),
            next_session: AtomicU64::new(1),
            next_attachment: AtomicU64::new(1),
        }
    }

    fn session(&self, id: &SessionId) -> Result<Arc<Session>, HostError> {
        self.sessions
            .lock()
            .expect("sessions lock")
            .get(id)
            .cloned()
            .ok_or_else(|| HostError::NoSession(id.clone()))
    }

    /// Profile, command and policy merged into what to exec.
    fn resolve(&self, req: &SpawnRequest) -> Result<(ResolvedSpawn, Profile), HostError> {
        let profile = match (&req.profile, &req.command) {
            (Some(id), _) => self
                .profiles()
                .into_iter()
                .find(|p| &p.id == id)
                .ok_or_else(|| HostError::NoProfile(id.clone()))?,
            (None, Some(cmd)) => Profile {
                id: cmd.clone(),
                name: cmd.clone(),
                path: PathBuf::from(cmd),
                args: req.args.clone(),
                env: BTreeMap::new(),
                is_default: false,
                takes_args: false,
            },
            (None, None) => return Err(HostError::NothingToSpawn),
        };
        let cwd = req
            .cwd
            .clone()
            .or_else(|| self.default_cwds().next())
            .unwrap_or_else(|| PathBuf::from("/"));
        let mut args = profile.args.clone();
        if req.profile.is_some() && profile.takes_args {
            args.extend(req.args.iter().cloned());
        }
        let mut spawn = ResolvedSpawn {
            program: profile.path.clone(),
            args,
            cwd,
        };
        self.cfg
            .spawn_policy
            .check(&spawn)
            .map_err(HostError::Refused)?;
        self.cfg
            .spawn_policy
            .check_env(&req.env)
            .map_err(HostError::Refused)?;
        // `portable-pty` would start in `HOME`, which the request can set, and the
        // policy would not know. The asked folder is checked first all the same, so
        // that a refused caller does not learn whether it exists.
        if !spawn.cwd.is_dir() {
            let default = self
                .default_cwds()
                .find(|dir| dir.is_dir())
                .unwrap_or_else(|| PathBuf::from("/"));
            let asked = std::mem::replace(&mut spawn.cwd, default);
            // The policy's reason would name the host's own folder.
            self.cfg.spawn_policy.check(&spawn).map_err(|_| {
                let asked = asked.display();
                HostError::Refused(format!(
                    "cwd is not a directory, nor is the default permitted: {asked}"
                ))
            })?;
        }
        Ok((spawn, profile))
    }

    /// Where a session starts when its request names no folder, or one that is
    /// not a directory, in order.
    fn default_cwds(&self) -> impl Iterator<Item = PathBuf> {
        [
            self.cfg.default_cwd.clone(),
            std::env::var_os("HOME").map(PathBuf::from),
            std::env::current_dir().ok(),
        ]
        .into_iter()
        .flatten()
    }

    /// The child's environment: the process's, then the terminal defaults, the
    /// profile's and the request's, then the host's [`EnvPolicy`]. A process
    /// variable that is not UTF-8 is left out, as no policy could see it.
    fn child_env(&self, profile: &Profile, req: &SpawnRequest) -> BTreeMap<String, String> {
        let mut env: BTreeMap<String, String> = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .collect();
        env.insert("TERM".into(), "xterm-256color".into());
        env.insert("COLORTERM".into(), "truecolor".into());
        env.insert("TERM_PROGRAM".into(), self.cfg.term_program.clone());
        if env.get("LANG").is_none_or(String::is_empty) {
            env.insert("LANG".into(), "en_US.UTF-8".into());
        }
        env.extend(profile.env.clone());
        env.extend(req.env.clone());
        self.cfg.env_policy.filter(&mut env);
        env
    }
}

impl SessionHost for InProcessHost {
    fn profiles(&self) -> Vec<Profile> {
        let mut out = detect_profiles();
        for extra in &self.cfg.extra_profiles {
            out.retain(|p| p.id != extra.id);
            out.push(extra.clone());
        }
        out
    }

    fn spawn(&self, req: SpawnRequest) -> Result<SessionInfo, HostError> {
        let (spawn, profile) = self.resolve(&req)?;
        let (cols, rows) = match (req.cols, req.rows) {
            (0, _) | (_, 0) => DEFAULT_SIZE,
            (c, r) => (c.max(2), r.max(2)),
        };
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| HostError::Pty(e.to_string()))?;

        let mut cmd = CommandBuilder::new(&spawn.program);
        cmd.args(&spawn.args);
        cmd.cwd(&spawn.cwd);
        cmd.env_clear();
        for (k, v) in self.child_env(&profile, &req) {
            cmd.env(k, v);
        }
        // Gone since the policy allowed it; see `resolve`.
        if !spawn.cwd.is_dir() {
            let gone = format!("the starting folder is gone: {}", spawn.cwd.display());
            return Err(HostError::Pty(gone));
        }
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| HostError::Pty(e.to_string()))?;
        // Ours must close, or the reader never sees EOF when the child exits.
        drop(pair.slave);

        let pid = child.process_id().unwrap_or(0);
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| HostError::Pty(e.to_string()))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| HostError::Pty(e.to_string()))?;

        let id = SessionId(format!("s{}", self.next_session.fetch_add(1, Relaxed)));
        let title = req.title.clone().unwrap_or_else(|| profile.name.clone());
        let session = Session::new(session::NewSession {
            id: id.clone(),
            pid,
            title,
            cwd: spawn.cwd.to_string_lossy().into_owned(),
            cols,
            rows,
            screen: (self.cfg.screen)(cols, rows),
            master: pair.master,
            writer,
            sigkill_timeout: self.cfg.sigkill_timeout,
        });
        session::start(&session, reader, child);
        let info = session.info();
        self.sessions
            .lock()
            .expect("sessions lock")
            .insert(id, session);
        Ok(info)
    }

    fn attach(&self, id: &SessionId, sink: Arc<dyn FrameSink>) -> Result<AttachInfo, HostError> {
        let att = AttachmentId(self.next_attachment.fetch_add(1, Relaxed));
        Ok(self.session(id)?.attach(att, sink))
    }

    fn write(
        &self,
        id: &SessionId,
        from: Option<AttachmentId>,
        data: &[u8],
    ) -> Result<(), HostError> {
        self.session(id)?.write(from, data)
    }

    fn resize(
        &self,
        id: &SessionId,
        attachment: AttachmentId,
        cols: u16,
        rows: u16,
    ) -> Result<(), HostError> {
        self.session(id)?
            .resize(attachment, cols.max(2), rows.max(2))
    }

    fn focus(&self, id: &SessionId, attachment: AttachmentId) -> Result<(), HostError> {
        self.session(id)?.focus(attachment)
    }

    fn ack(&self, id: &SessionId, attachment: AttachmentId, bytes: u64) -> Result<(), HostError> {
        self.session(id)?.ack(attachment, bytes)
    }

    fn detach(&self, id: &SessionId, attachment: AttachmentId) -> Result<(), HostError> {
        self.session(id)?.detach(attachment)
    }

    fn kill(&self, id: &SessionId, signal: Option<i32>) -> Result<(), HostError> {
        let session = self.session(id)?;
        if session.kill(signal) {
            self.sessions.lock().expect("sessions lock").remove(id);
        }
        Ok(())
    }

    fn list(&self) -> Vec<SessionInfo> {
        let mut all: Vec<_> = self
            .sessions
            .lock()
            .expect("sessions lock")
            .values()
            .map(|s| s.info())
            .collect();
        all.sort_by(|a, b| (a.id.0.len(), &a.id.0).cmp(&(b.id.0.len(), &b.id.0)));
        all
    }

    fn stats(&self, id: &SessionId) -> Result<Stats, HostError> {
        Ok(self.session(id)?.stats())
    }
}

impl Drop for InProcessHost {
    fn drop(&mut self) {
        let sessions = std::mem::take(&mut *self.sessions.lock().expect("sessions lock"));
        for s in sessions.values() {
            s.kill_now();
        }
    }
}

/// One read, retried on `Interrupted`. `None` at EOF or on any other error.
pub(crate) fn read_some(r: &mut dyn Read, buf: &mut [u8]) -> Option<usize> {
    loop {
        match r.read(buf) {
            Ok(0) => return None,
            Ok(n) => return Some(n),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}
