/**
 * The prompt every repair agent gets.
 *
 * One prompt for every agent, and for a host that binds `repair` to its own
 * agent runner, so the rules the executor checks (`execute.ts`) are stated the
 * same way wherever the agent runs. The agent is told what is wrong and what it
 * may not do. The executor stages, commits, verifies and pushes.
 */

import type { RepairRequest } from '../ports.ts'

const TASK: Record<RepairRequest['kind'], string> = {
  conflict:
    `Bringing the pull request's branch up to date with its base stopped on conflicts that no ` +
    `automatic rule could resolve. The merge or rebase is open in your working directory and the ` +
    `conflicted files hold conflict markers. Resolve each conflict so the result keeps what ` +
    `both sides intended, and remove every marker.`,
  'verify-failed':
    `The pull request's branch was brought up to date with its base, but the checks that must ` +
    `pass before it is pushed now fail. Fix the cause in the files so they pass.`,
}

/**
 * The instruction for one repair: what happened, which files to look at, and
 * the rules the result is checked against.
 */
export function repairPrompt(req: RepairRequest): string {
  const replay =
    req.replaying === undefined
      ? []
      : [
          `This is a rebase, stopped while replaying commit ${req.replaying.sha.slice(0, 12)} ("${req.replaying.subject}") onto ${req.replaying.onto}. Resolve it so that commit keeps its own intent on top of the new base. Do not apply later commits' changes or the branch's final state.`,
          '',
        ]
  const handoff = req.handoff
  const files = req.paths.length === 0 ? '(none listed)' : req.paths.map((p) => `- ${p}`).join('\n')
  return [
    `You are repairing pull request #${req.pr}: branch \`${req.head}\` is being updated onto \`${req.base}\`.`,
    '',
    TASK[req.kind],
    '',
    ...replay,
    ...(handoff === undefined
      ? []
      : [
          `You finish this rebase yourself. Resolve the files, stage each with \`git add <file>\` (or \`git rm <file>\`), then run exactly \`git rebase --continue\`. When it stops again, do the same for that commit, until no rebase is in progress. If it stops at more than ${handoff.maxStops} commit(s), this one included, leave it and say so.`,
          '',
        ]),
    'What went wrong:',
    req.reason,
    '',
    req.kind === 'conflict' ? 'Conflicted files:' : 'Files the update changed:',
    files,
    '',
    'Rules. Your work is checked against them and rejected if any is broken:',
    '- Edit files in this working directory only.',
    ...(handoff === undefined
      ? [
          '- Do not commit, amend, merge, rebase, cherry-pick, push, switch branches, or create any branch, tag or other ref. The caller stages and commits what you leave.',
          '- Do not change the commit a submodule is at, and add no repository inside this one.',
        ]
      : [
          '- Run no git command that changes anything other than those three. Do not skip, abort, commit, amend, push, stash, switch branches, or create any branch, tag or other ref.',
          '- Keep every commit, in order, with its author and message. A commit you leave empty counts as dropped.',
          '- Change only commits that stop on a conflict, and in them only what the conflict needs. Stage only the files you resolved.',
          '- Do not settle a conflict in a submodule, nor add a repository inside this one. Leave the rebase at that stop and say so.',
        ]),
    '- Leave no conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) in any file.',
    '- Leave no whitespace errors: `git diff --check` must be clean.',
    '- Change only what the problem needs. Do not reformat or refactor other code.',
    handoff === undefined
      ? '- If you cannot fix it with confidence, change nothing and say why.'
      : '- If you cannot resolve a stop with confidence, leave the rebase where it is and say why.',
    '',
    'Finish with one line saying what you did. That line is recorded as the repair note.',
  ].join('\n')
}
