# Working in osdlc/osdlc

- What holds for every library here: [packages/README.md](./packages/README.md).
- This repository's standards: [docs/planning/standards/](./docs/planning/standards/README.md).
  Follow them in every change.
- When you add or change a feature of a library, document it in that library
  in the same change: a short usage section in its `README.md`, and a page
  under its `docs/guide/` when it needs more than an example. See
  [S-document-features-as-added](./docs/planning/standards/S-document-features-as-added.md).
- To maintain a library, run `/craft:lib-maintain <package>`: it gathers the
  library's open issues and PRs, its twin's parity gaps and its consumers,
  plans the work, and once you pick the scope carries it out in PRs.
  `.claude/settings.json` enables `craft` from
  [osdlc/marketplace](https://github.com/osdlc/marketplace). The code-host owners we control, searched for issues, PRs and
  consumers, are `osdlc` and `sksizer`.

## Work starts from an issue

Implementation work (a change to code, tests, configuration or the build)
starts from a GitHub issue in this repository, and its pull request says
`Closes #<issue>`. When there is no issue, open one before you start.

If the issue already has the `claimed` label, leave it as it is and pick
another. Otherwise groom it, accurately and completely, before you claim it.
It states:

- the goal, and the problem behind it;
- what is in scope, and what is not;
- acceptance criteria a reviewer can check;
- the approach, and the prior art it builds on: our own libraries first, then
  outside ones;
- links to related issues, pull requests and planning documents.

When any of these is missing or no longer true, fix the issue first. Ask the
owner about what only they can decide. Then claim it, as "Claiming issues"
says, before you change anything.

The owner can tell you to skip the issue, the grooming or the claim. Challenge
that once before you comply: say what skipping risks for this work, such as
two sessions doing it at once or a change with no agreed goal, and ask them to
confirm. Go ahead only when they do, and say in the pull request that they
waived it.

## Claiming issues

The `claimed` label on a GitHub issue means someone is working on it. Several
people and agents work here at once, so claim an issue before you start on it:

1. Read the issue's current labels. If it has `claimed`, pick another issue.
2. Add the `claimed` label, then comment `Claimed: <branch>` with the branch
   you will work on. Agents often share one login, so the comment is what
   tells claims apart.
3. Read the comments again. The earliest `Claimed:` comment with no
   `Released:` after it holds. A `Released:` ends only the `Claimed:` comment
   that names the same branch. If the claim that holds is not yours, comment
   `Released: <branch>`, leave the label on, and pick another issue.

Put `Closes #<issue>` in the pull request. Release the claim when that pull
request merges or is closed without merging, or when you stop without
finishing: comment `Released: <branch>`, and remove the label unless another
claim is still open. Closing the issue does neither. After a merge, the
session tending the pull request does it, or the owner does. Do not remove
another claim unless the owner asks you to.

## Code reviews

Every pull request, however small, is reviewed, and every finding answered,
before it is marked ready for review and before you tell the owner it is
ready. Keep it a draft until then. Skip this only when the owner says to, and
say so in the pull request.

Run the review in the first of these places that works. The order keeps
reviews off your machine, so its resources stay free:

1. **GitHub.** Ask for a review in a pull request comment, as "The GitHub
   review" below says. The `claude` workflow runs `/craft:code-review` and
   replies on the pull request.
2. **A Claude Code cloud session.** When the workflow cannot run, run the
   review in a cloud session that has this repository. If your own session
   already runs in the cloud, that one counts. Otherwise start one: from a
   terminal, `claude --model <model> --cloud '<brief>'`; without one, a
   one-off cloud scheduled task (`/schedule`). Brief it to check out the pull
   request's branch, run `/craft:code-review origin/<base>` with the pull
   request's base branch, and post the findings as a pull request comment. Two
   things are not this step: the paid `claude ultrareview`, and the Agent
   tool's `isolation: "remote"` unless its commands ran in the cloud, because
   it can run on your machine without saying so.
3. **This machine.** When no cloud session can run, do the same in your own
   session.

Where a session has no `craft` plugin, follow the skill's own text:
`.claude-plugin/packs/craft/skills/code-review/SKILL.md` in
`osdlc/marketplace`.

When you move past a step, say in the pull request why it did not work.
Whichever step ran, answer each finding on the pull request and fix the ones
that are real. Then review the fix commits too, until a pass finds nothing
new, for at most three passes. Findings still open after the third go to the
owner. For each pass, name the commit it reviewed.

**Model.** Use `claude-fable-5-2` by default. For a change with no code in it
(docs, planning files, comments, screenshot baselines) use
`claude-sonnet-5-6`. For a trivial one, in code or not (a typo, a version
bump, a file rename with no change in logic), use `claude-haiku-5-5`. Set it
with `--model`, or on the scheduled task. A session that cannot change its
model reviews on the one it has. Either way, say in the pull request which
model reviewed it.

### The GitHub review

Start the comment's first line with `@claude review --model <model>`, typed
without the backticks, then an optional focus (later lines count too). Always
pass `--model`: without it the run uses `PR_AGENT_MODEL`, or Claude Code's
default when that is empty. Write it as plain text: in backticks, a code block
or a quote it is ignored, and anywhere but the start of the comment it gets a
free-form answer instead of a review.

The workflow runs with the repository's `ANTHROPIC_API_KEY` secret. It replies
with a pull request comment, not a GitHub review. It opens with **Claude
review done**, or **Claude review failed** followed by the error. It ends with
a link to the run log and `<!-- claude-review: done head=<sha> -->`, or
`failed` in place of `done`. Wait for that marker and check that `head` is
your latest commit.

Only logins in the repository variable `PR_AGENT_TRIGGER_USERS` can start a
review. A comment from anyone else, a bot token included, starts no run and
gets no reply: ask the owner to post it, or go on to step 2.

The workflow cannot run when your login cannot trigger it, or when the run or
its reply shows an error, for example when the API credits have run out. Go on
to step 2 then.
