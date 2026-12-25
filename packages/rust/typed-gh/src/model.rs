//! What the typed calls return, and the shapes of gh's JSON they are read
//! from. Values GitHub may add to, such as a review's state, stay text.

use serde::{Deserialize, Serialize};

use crate::repo::RepoSlug;

/// The longest description GitHub keeps on a commit status, in characters.
pub const DESCRIPTION_LIMIT: usize = 140;

/// The most commits GitHub lists for a pull request, its first ones.
pub const PR_COMMITS_LIMIT: usize = 250;

/// Who did something.
///
/// [`login`](Actor::login) is the identity: it ends in `[bot]` exactly when the
/// account is a bot, so a bot and a user with the same name never compare equal.
/// Brackets cannot be in a user's login. GitHub's logins do not differ by case.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Actor {
    /// The login, as the REST API writes it for most bots: `name[bot]`. A bot
    /// that REST names without the suffix gets it too.
    pub login: String,
    /// Whether the account is a bot.
    pub is_bot: bool,
}

impl Actor {
    /// The login without `[bot]`: what to show, not what to compare.
    pub fn name(&self) -> &str {
        self.login.strip_suffix("[bot]").unwrap_or(&self.login)
    }

    /// GitHub spells one bot `name` (GraphQL), `app/name` (`gh pr view`) and
    /// `name[bot]` (REST). `None` when nothing is left of the login.
    fn from_login(raw: &str, flagged: bool) -> Option<Actor> {
        let name = raw
            .strip_suffix("[bot]")
            .or_else(|| raw.strip_prefix("app/"))
            .unwrap_or(raw);
        let is_bot = flagged || name != raw;
        (!name.is_empty()).then(|| Actor {
            login: if is_bot {
                format!("{name}[bot]")
            } else {
                name.to_owned()
            },
            is_bot,
        })
    }
}

/// A REST `user`.
#[derive(Deserialize)]
pub(crate) struct RawActor {
    #[serde(default)]
    login: String,
    // Some bots, such as Copilot, have no `[bot]` in their login.
    #[serde(default, rename = "type")]
    kind: String,
}

fn actor(raw: Option<RawActor>) -> Option<Actor> {
    raw.and_then(|raw| Actor::from_login(&raw.login, raw.kind == "Bot"))
}

/// A GraphQL `author`, whose type says whether it is a bot.
#[derive(Deserialize)]
struct RawGraphqlActor {
    #[serde(rename = "__typename")]
    typename: String,
    login: String,
}

fn graphql_actor(raw: Option<RawGraphqlActor>) -> Option<Actor> {
    raw.and_then(|raw| Actor::from_login(&raw.login, raw.typename == "Bot"))
}

/// A label on a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[non_exhaustive]
pub struct Label {
    /// Its name.
    pub name: String,
}

/// A list GitHub or the call may have cut short.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Listing<T> {
    /// What was read.
    pub items: Vec<T>,
    /// A cap was reached, so there may be more than `items`. Do not take
    /// `items` for the whole list when it is set.
    pub truncated: bool,
}

impl<T> Listing<T> {
    pub(crate) fn new(items: Vec<T>, truncated: bool) -> Listing<T> {
        Listing { items, truncated }
    }
}

/// A field of [`PullRequest`] that [`pr_view_with`](crate::verbs::pr_view_with)
/// reads only when asked: without it, the field is `None`.
///
/// `mergeable` and `merge_state_status` are the costly pair: GitHub computes
/// them when they are asked for, so `pr_view` does not ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum PrField {
    /// [`PullRequest::mergeable`].
    Mergeable,
    /// [`PullRequest::merge_state_status`].
    MergeStateStatus,
    /// [`PullRequest::review_decision`].
    ReviewDecision,
    /// [`PullRequest::merged_at`].
    MergedAt,
    /// [`PullRequest::closed_at`].
    ClosedAt,
}

impl PrField {
    /// Every field, in the order declared.
    pub const ALL: &'static [PrField] = &[
        PrField::Mergeable,
        PrField::MergeStateStatus,
        PrField::ReviewDecision,
        PrField::MergedAt,
        PrField::ClosedAt,
    ];

    /// Its name in GitHub's GraphQL API and in the TypeScript twin's
    /// `fields`, such as `mergeStateStatus`.
    pub fn name(self) -> &'static str {
        match self {
            PrField::Mergeable => "mergeable",
            PrField::MergeStateStatus => "mergeStateStatus",
            PrField::ReviewDecision => "reviewDecision",
            PrField::MergedAt => "mergedAt",
            PrField::ClosedAt => "closedAt",
        }
    }
}

/// A pull request, as `pr_view` reads it.
///
/// The fields of [`PrField`] are `None` unless the read asked for them.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PullRequest {
    /// Its number.
    pub number: u64,
    /// Its title.
    pub title: String,
    /// Who opened it; `None` when the account is gone.
    pub author: Option<Actor>,
    /// `OPEN`, `CLOSED` or `MERGED`.
    pub state: String,
    /// Whether it is a draft.
    pub is_draft: bool,
    /// Whether the head branch is in another repository, such as a fork.
    pub is_cross_repository: bool,
    /// The head repository's name; `None` when it is gone.
    pub head_repository: Option<String>,
    /// The head repository's owner; `None` when it is gone.
    pub head_repository_owner: Option<String>,
    /// All of its labels, in GitHub's order.
    pub labels: Vec<Label>,
    /// The base branch.
    pub base_ref_name: String,
    /// The base commit.
    pub base_ref_oid: String,
    /// The head branch's name, without a fork's owner.
    pub head_ref_name: String,
    /// The head commit.
    pub head_ref_oid: String,
    /// Its page.
    pub url: String,
    /// `MERGEABLE`, `CONFLICTING` or `UNKNOWN`, GitHub's word, when
    /// [`PrField::Mergeable`] was asked for. `UNKNOWN` also means GitHub has
    /// not worked it out yet: read again later.
    pub mergeable: Option<String>,
    /// The merge button's state, such as `CLEAN`, `BLOCKED`, `BEHIND`,
    /// `DIRTY`, `DRAFT`, `UNSTABLE` or `UNKNOWN`, when
    /// [`PrField::MergeStateStatus`] was asked for. `BEHIND` appears only when
    /// branch protection requires an up-to-date branch.
    pub merge_state_status: Option<String>,
    /// `APPROVED`, `CHANGES_REQUESTED` or `REVIEW_REQUIRED`, when
    /// [`PrField::ReviewDecision`] was asked for. `None` also when there is no
    /// decision, or the repository requires no review.
    pub review_decision: Option<String>,
    /// When it was merged, as GitHub writes it, when [`PrField::MergedAt`] was
    /// asked for. `None` also for one not merged.
    pub merged_at: Option<String>,
    /// When it was closed, merging included, as GitHub writes it, when
    /// [`PrField::ClosedAt`] was asked for. `None` also for an open one.
    pub closed_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawPullRequest {
    number: u64,
    title: String,
    author: Option<RawGraphqlActor>,
    state: String,
    is_draft: bool,
    is_cross_repository: bool,
    head_repository: Option<Named>,
    head_repository_owner: Option<Named>,
    labels: Counted<Label>,
    base_ref_name: String,
    base_ref_oid: String,
    head_ref_name: String,
    head_ref_oid: String,
    url: String,
    // Absent unless asked for.
    #[serde(default)]
    mergeable: Option<String>,
    #[serde(default)]
    merge_state_status: Option<String>,
    #[serde(default)]
    review_decision: Option<String>,
    #[serde(default)]
    merged_at: Option<String>,
    #[serde(default)]
    closed_at: Option<String>,
}

impl TryFrom<RawPullRequest> for PullRequest {
    type Error = String;

    fn try_from(raw: RawPullRequest) -> Result<Self, String> {
        if raw.labels.is_cut() {
            return Err(format!(
                "the pull request has {} labels and only {} were read",
                raw.labels.total_count,
                raw.labels.nodes.len()
            ));
        }
        Ok(PullRequest {
            number: raw.number,
            title: raw.title,
            author: graphql_actor(raw.author),
            state: raw.state,
            is_draft: raw.is_draft,
            is_cross_repository: raw.is_cross_repository,
            head_repository: filled(raw.head_repository.map(|r| r.name)),
            head_repository_owner: filled(raw.head_repository_owner.map(|o| o.login)),
            labels: raw.labels.nodes,
            base_ref_name: raw.base_ref_name,
            base_ref_oid: raw.base_ref_oid,
            head_ref_name: raw.head_ref_name,
            head_ref_oid: raw.head_ref_oid,
            url: raw.url,
            mergeable: filled(raw.mergeable),
            merge_state_status: filled(raw.merge_state_status),
            review_decision: filled(raw.review_decision),
            merged_at: filled(raw.merged_at),
            closed_at: filled(raw.closed_at),
        })
    }
}

/// A pull request's head commit with that commit's checks, read together.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct CheckRollup {
    /// The head commit the checks belong to.
    pub head_ref_oid: String,
    /// The check runs and commit statuses, in GitHub's order.
    pub checks: Vec<Check>,
}

/// One entry of a `statusCheckRollup`, with GitHub's own words.
///
/// Anyone who can write to the repository, a workflow included, can post a
/// check or status under any name. This does not say who did.
///
/// A later version may say, so a match needs a wildcard and `..`:
///
/// ```compile_fail,E0004
/// fn kind(check: typed_gh::Check) -> u8 {
///     match check {
///         typed_gh::Check::Run { .. } => 0,
///         typed_gh::Check::Status { .. } => 1,
///     }
/// }
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Check {
    /// A check run.
    #[non_exhaustive]
    Run {
        /// Its name.
        name: String,
        /// Such as `COMPLETED` or `IN_PROGRESS`.
        status: String,
        /// Such as `SUCCESS`; `None` until there is one.
        conclusion: Option<String>,
        /// Its details page.
        url: Option<String>,
    },
    /// A commit status.
    #[non_exhaustive]
    Status {
        /// Its context.
        context: String,
        /// Such as `SUCCESS` or `PENDING`.
        state: String,
        /// Its target page.
        url: Option<String>,
    },
}

fn filled(text: Option<String>) -> Option<String> {
    text.filter(|text| !text.is_empty())
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
pub(crate) enum RawCheck {
    #[serde(rename_all = "camelCase")]
    CheckRun {
        name: String,
        status: String,
        conclusion: Option<String>,
        details_url: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    StatusContext {
        context: String,
        state: String,
        target_url: Option<String>,
    },
}

impl From<RawCheck> for Check {
    fn from(raw: RawCheck) -> Self {
        match raw {
            RawCheck::CheckRun {
                name,
                status,
                conclusion,
                details_url,
            } => Check::Run {
                name,
                status,
                conclusion: filled(conclusion),
                url: filled(details_url),
            },
            RawCheck::StatusContext {
                context,
                state,
                target_url,
            } => Check::Status {
                context,
                state,
                url: filled(target_url),
            },
        }
    }
}

/// An open pull request and where its head branch lives.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PrHead {
    /// Its number.
    pub number: u64,
    /// The head repository's name; `None` when it is gone.
    pub head_repository: Option<String>,
    /// The head repository's owner; `None` when it is gone.
    pub head_repository_owner: Option<String>,
}

impl PrHead {
    /// Whether the head branch is in `repo`, and not in a fork. GitHub's
    /// names do not differ by case.
    pub fn head_is_in(&self, repo: &RepoSlug) -> bool {
        let same =
            |a: &Option<String>, b: &str| a.as_ref().is_some_and(|a| a.eq_ignore_ascii_case(b));
        same(&self.head_repository_owner, repo.owner()) && same(&self.head_repository, repo.name())
    }
}

#[derive(Deserialize)]
struct Named {
    #[serde(default)]
    name: String,
    #[serde(default)]
    login: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawPrHead {
    number: u64,
    head_repository: Option<Named>,
    head_repository_owner: Option<Named>,
}

impl From<RawPrHead> for PrHead {
    fn from(raw: RawPrHead) -> Self {
        PrHead {
            number: raw.number,
            head_repository: filled(raw.head_repository.map(|r| r.name)),
            head_repository_owner: filled(raw.head_repository_owner.map(|o| o.login)),
        }
    }
}

/// A commit of a pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Commit {
    /// Its sha.
    pub sha: String,
    /// The GitHub account that wrote it; `None` when GitHub knows none.
    pub author: Option<Actor>,
    /// The author's name as git has it: free text, which anyone can set to any
    /// login. Never an identity.
    pub author_name: String,
    /// The whole message.
    pub message: String,
    /// The committer's date, as GitHub writes it.
    pub committed_at: String,
    /// Its parents' shas, in order.
    pub parents: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct RawCommit {
    sha: String,
    author: Option<RawActor>,
    commit: RawCommitDetail,
    parents: Vec<RawParent>,
}

#[derive(Deserialize)]
struct RawCommitDetail {
    message: String,
    author: RawGitAuthor,
    committer: RawGitCommitter,
}

#[derive(Deserialize)]
struct RawGitAuthor {
    name: String,
}

#[derive(Deserialize)]
struct RawGitCommitter {
    date: String,
}

#[derive(Deserialize)]
struct RawParent {
    sha: String,
}

impl From<RawCommit> for Commit {
    fn from(raw: RawCommit) -> Self {
        Commit {
            sha: raw.sha,
            author: actor(raw.author),
            author_name: raw.commit.author.name,
            message: raw.commit.message,
            committed_at: raw.commit.committer.date,
            parents: raw.parents.into_iter().map(|p| p.sha).collect(),
        }
    }
}

/// A review of a pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Review {
    /// The reviewer; `None` when GitHub names none. An account that is gone
    /// may instead be the user `ghost`.
    pub author: Option<Actor>,
    /// Such as `OWNER` or `MEMBER`, when GitHub gave one.
    pub author_association: Option<String>,
    /// `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED` or `PENDING`.
    pub state: String,
    /// The commit reviewed; `None` when GitHub no longer has it.
    pub commit_id: Option<String>,
    /// When it was submitted; `None` for a pending one.
    pub submitted_at: Option<String>,
    /// Its text, which may be empty.
    pub body: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct RawReview {
    user: Option<RawActor>,
    author_association: Option<String>,
    state: String,
    commit_id: Option<String>,
    submitted_at: Option<String>,
    body: Option<String>,
}

impl From<RawReview> for Review {
    fn from(raw: RawReview) -> Self {
        Review {
            author: actor(raw.user),
            author_association: raw.author_association,
            state: raw.state,
            commit_id: raw.commit_id,
            submitted_at: raw.submitted_at,
            body: raw.body,
        }
    }
}

/// A review thread, with at most its first 100 comments.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ReviewThread {
    /// Its node id.
    pub id: String,
    /// Whether it is resolved.
    pub is_resolved: bool,
    /// The file it is on.
    pub path: Option<String>,
    /// The line it is on now; `None` when outdated.
    pub line: Option<u32>,
    /// The line it was made on.
    pub original_line: Option<u32>,
    /// Its comments, oldest first, at most the first 100.
    pub comments: Vec<ThreadComment>,
    /// The thread has more comments than `comments`, so its latest are
    /// missing. `is_resolved` is the whole thread's either way.
    pub comments_truncated: bool,
}

/// One comment of a [`ReviewThread`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ThreadComment {
    /// Who wrote it; `None` when the account is gone.
    pub author: Option<Actor>,
    /// Its text.
    pub body: String,
    /// When it was written.
    pub created_at: String,
}

#[derive(Deserialize)]
pub(crate) struct Nodes<T> {
    pub(crate) nodes: Vec<T>,
}

/// A connection read to its first page, with how much it holds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Counted<T> {
    total_count: u64,
    nodes: Vec<T>,
}

impl<T> Counted<T> {
    fn is_cut(&self) -> bool {
        self.total_count > self.nodes.len() as u64
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RawThread {
    id: String,
    is_resolved: bool,
    path: Option<String>,
    line: Option<u32>,
    original_line: Option<u32>,
    comments: Counted<RawThreadComment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawThreadComment {
    author: Option<RawGraphqlActor>,
    body: String,
    created_at: String,
}

impl From<RawThread> for ReviewThread {
    fn from(raw: RawThread) -> Self {
        ReviewThread {
            id: raw.id,
            is_resolved: raw.is_resolved,
            path: raw.path,
            line: raw.line,
            original_line: raw.original_line,
            comments_truncated: raw.comments.is_cut(),
            comments: raw
                .comments
                .nodes
                .into_iter()
                .map(|c| ThreadComment {
                    author: graphql_actor(c.author),
                    body: c.body,
                    created_at: c.created_at,
                })
                .collect(),
        }
    }
}

/// A conversation comment of an issue or pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Comment {
    /// Its REST id, which `issue_comment_edit` takes.
    pub id: u64,
    /// Who wrote it; `None` when GitHub names none. An account that is gone
    /// may instead be the user `ghost`.
    pub author: Option<Actor>,
    /// Its text.
    pub body: String,
    /// When it was written.
    pub created_at: String,
    /// When it was last changed.
    pub updated_at: String,
    /// Its page.
    pub url: String,
}

#[derive(Deserialize)]
pub(crate) struct RawComment {
    id: u64,
    user: Option<RawActor>,
    body: String,
    created_at: String,
    updated_at: String,
    html_url: String,
}

impl From<RawComment> for Comment {
    fn from(raw: RawComment) -> Self {
        Comment {
            id: raw.id,
            author: actor(raw.user),
            body: raw.body,
            created_at: raw.created_at,
            updated_at: raw.updated_at,
            url: raw.html_url,
        }
    }
}

/// A repository, as `repo_view` reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Repository {
    /// `owner/name`.
    pub name_with_owner: RepoSlug,
    /// The host it is on, such as `github.com`.
    pub hostname: String,
}

/// Who owns a repository.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct RepoOwner {
    /// The owner's login.
    pub login: String,
    /// Whether the owner is an organization.
    pub is_organization: bool,
}

/// The states a commit status can be set to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CommitStatusState {
    /// `success`
    Success,
    /// `failure`
    Failure,
    /// `pending`
    Pending,
    /// `error`
    Error,
}

/// A commit status to set.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct NewStatus {
    /// Its state.
    pub state: CommitStatusState,
    /// What the status is for. An empty one is refused.
    pub context: String,
    /// Cut to [`DESCRIPTION_LIMIT`] characters when sent.
    pub description: String,
    /// A page about it.
    pub target_url: Option<String>,
}

impl NewStatus {
    /// A status with no target page.
    pub fn new(
        state: CommitStatusState,
        context: impl Into<String>,
        description: impl Into<String>,
    ) -> NewStatus {
        NewStatus {
            state,
            context: context.into(),
            description: description.into(),
            target_url: None,
        }
    }

    /// The status with this target page.
    #[must_use]
    pub fn with_target_url(mut self, url: impl Into<String>) -> NewStatus {
        self.target_url = Some(url.into());
        self
    }
}
