# Spec #8 — GitHub AI Agent: Workspace & Git

> **Created:** 2026-11-27 · **Status:** approved 2026-11-29 (draft 2026-11-27); the overview and the earlier specs' notes
> were updated with the approval. WG1–WG11 come from the interview of 2026-11-27 and were confirmed by the developer; WGW1–WGW27 were decided while writing (to review). A
> fresh-context review (2026-11-27) found eight problems; the fixes with one right answer are applied and marked
> "2026-11-27, review" (WGW3, WGW2, row 37, row 39, WGW25–WGW27, the `WS_DIRTY` body, three matrix rows); its two
> choices are interviewed: WG12 and WG13 (2026-11-28, confirmed). Write-time interview (2026-11-29): WGW9 changed (the
> setup command's last lines are posted, with `WS_SETUP_FAILED`, new row 41), WGW13 confirmed; the other WGW decisions
> follow from rules already settled and are reviewed with this spec. 2026-11-29, plan: built from
> `docs/plans/spec-github-agent-workspace-git.md` (approved 2026-11-29, `eeacc8a`); its fixes with no choice and its
> confirmed WP1–WP3, WP32, WP33 are written in below, each marked "2026-11-29, plan". Its git probe (GitHub half, T0)
> confirmed WGW6: GitHub accepts the token as the `extraheader`.
>
> **Repos:** bot [`Hugoer/sdd-agent`](https://github.com/Hugoer/sdd-agent) (this repo) · target
> [`Hugoer/sdd-agent-sandbox`](https://github.com/Hugoer/sdd-agent-sandbox)
>
> **Why this file exists:** overview §1 row 8 (module id `workspace-git`) and the build order (… → 13 → **8** → 9 →
> 10). After the last `/approve` of a run, the bot needs a place on the developer's machine to write code, and git
> work done as the bot, never as the developer. Today the run stops there (`step-not-built` at `workspace`). This spec
> builds that place and its git: a coding worker next to the normal one, a queue of approvals, one git worktree per
> run, the setup command, the bot's identity and a fresh token per git command. The Coder itself is spec 9.
>
> **Sources:**
> - `docs/specs/spec-github-agent-architecture-overview.md` (normative): D2, D11, D12, D13, D15, D24, F5, F6; §1 row 8
>   and the build order; §2; §3 rows 18, 19, 21–23, 28, 30, 36 and the step outcomes `WS_BUSY`, `WS_DIRTY`,
>   `WS_CLAIMED`; §5 (`WORKSPACE_*`); §6 (`Workspace`, `WebhookEvent`); §7 rules 6, 10, 12, 13, 14; edge case 8.
> - `docs/idea/github-ai-agent-master-technical-spec.md` §10 "Execution environment (MVP)", "Coder" (the git part),
>   "Identity" (moved here, see "Changes to the idea doc").
> - "Agreed for later specs" → spec 8 in spec 5 (`router-session-lease`: `WS_DIRTY` retryable?, the branch uses
>   `Run.number`), spec 7 (`spec-plan-approvals`: after the last approval; a `/retry` of today's `workspace` stop),
>   spec 11 (`skill-discovery`, SD13: a git-backed `RepoProvider`), spec 12 (`bot-data-protection`, BDW10: no
>   protected-path check at commit), spec 13 (`bot-feedback`: `ready-for-dev` while an approval waits; the queued
>   comment is its own answer) and spec 14 (`up-to-date-approvals`, UAW8: a queued approval isn't asked about again).
> - The code it changes: `src/workflow/decide.ts`, `src/workflow/router.service.ts`, `src/workflow/stop-cause.ts`,
>   `src/workflow/run.service.ts`, `src/workflow/startup-sweep.service.ts`, `src/events/events.worker.ts`,
>   `src/events/event-processor.ts`, `src/config/env.schema.ts`, `prisma/schema.prisma`; read, unchanged:
>   `src/workflow/session-lease.service.ts`, `src/workflow/needs-human.service.ts`, `src/workflow/working-sign.service.ts`,
>   `src/github/github-repo.provider.ts` (`getPushCredentials`), `src/documents/approval-check.ts` (the `done` verdict),
>   `src/documents/documents.handler.ts` (the `executing` reply).
> - The interview of 2026-11-27 and two checks run that day on a throwaway repo: a worktree whose only extra files
>   are ignored (`.env`, `node_modules`) is removed by `git worktree remove` without `--force`; an extra ignore file
>   passed with `-c core.excludesFile=…` keeps a file out of `git status` and `git add -A`, unless the repo's own
>   `.gitignore` un-ignores it (`!.env.test`).

## Objective

After the last `/approve` of a run, the bot prepares a clean place to code, as itself, without touching the
developer's checkout, and keeps answering every other issue meanwhile:

- **a coding worker:** coding jobs run one at a time in a second worker, next to the normal worker that answers
  Grill Me, writes Specs and Plans and replies. An approval that has to wait gets one comment saying for what.
- **one worktree per run:** the bot fetches `main`, creates a git worktree for the run (a second working folder of
  the developer's clone, `42-run-2`), copies the target repo's local env file into it when one is configured, and
  runs the setup command (`npm ci`) from scratch. The bot removes the worktree when the job ends with nothing left
  uncommitted, and keeps it when it holds changes.
- **git as the bot:** every git command runs in the bot's code with a fresh App token for network commands, commits
  as `<app>[bot]`, never uses the developer's global git settings or keys (2026-11-28, WG13: was "never reads … the
  developer's git settings"; the clone's own settings apply, a few are refused), and never changes the developer's
  branches or files. Commit and push are built and proven here (`npm run workspace:smoke`); the Coder (spec 9) calls
  them. The commands the developer configures (`npm ci`) run with the developer's own settings (WG13).

Who benefits: the developer (their clone, identity and secrets stay theirs), everyone waiting on an issue (the bot
stays responsive and says when an approval waits), and the usage data (how long approvals wait, what preparing
costs).

Until spec 9 is built, a run that reaches the code stops at step `code` with spec 5's `step-not-built` comment,
right after its worktree was prepared (and then removed).

## Scope

- **In:**
  - The coding worker and the queue: the event status `WAITING_WORKSPACE`, the hand-off from the normal worker, the
    oldest approval first, the queued comment, the workspace lease (one coding job at a time, crash-safe).
  - The workspace step (`workspace` handler, op `claim`): the working sign, the leftover check, the fetch, the run's
    worktree, the env file, the setup command, the check after it; the outcomes `WS_QUEUED`, `WS_DIRTY`,
    `WS_CLAIMED`.
  - The job's end: the worktree removed or kept, the lease released, the job row closed.
  - The git runner: `execFile`, isolated from the developer's git settings, a minimal environment, a fresh token per
    network command, commits as the bot, the push guards (never the base branch, never forced, the diff scanned).
  - Commit and push (built here, first called by spec 9) and `npm run workspace:smoke`.
  - Startup checks, the configuration, `workspace_jobs` (usage data), the invariants script.
  - The rows of overview §3 this changes (18, 19 → 21–23, the new rows 37 and 38, the cancel of a waiting approval).
- **Out:**
  - The Coder: its loop, file tools, commands, lint and tests, the PR, red and interrupted runs (spec 9). Spec 9 also
    creates the run's branch, at its first commit (WG4).
  - Parallel coding jobs (Future, idea doc §11 "Scalable execution").
  - Reading the repo for Grill Me, Spec and Plan from a local copy, code search (spec 15, `local-repo-reads`, WG11).
  - Deleting branches, local or on GitHub; cleaning kept worktrees (always a person's call, §7 rule 13).

## Decisions (interview 2026-11-27, all confirmed)

- **WG1 A second worker for coding jobs, next to the normal worker** (amends spec 5's RL7 "one event at a time").
  - Today one worker handles one event at a time. A Spec takes 1–5 minutes; the Coder will take longer. With one
    worker, every other issue waits silently while one issue is coded, and the overview's queued comment (D11, row
    21) can never appear: the workspace is always free when the next event's turn comes.
  - Now the normal worker keeps answering every issue (Grill Me, Spec, Plan, replies, one event at a time as
    before), and a coding worker runs one coding job at a time beside it. Example: 10:00 Ana `/approve`s #1's Plan
    and coding #1 starts (say 20 minutes); 10:05 Ben's Grill answer on #3 gets its next question as usual; 10:06
    Carla `/approve`s #2's Plan and gets the queued comment; 10:20 #2's job starts by itself.
  - Not a scaling change: still one coding job at a time and one normal event at a time. The issue being coded
    still waits for its own events (a comment, removing its label) until its job ends, as before (the session
    lease); spec 9 may let the Coder stop early on a cancel.
  - Risks the spec covers: two model calls at once (Gemini's per-minute limit is reached sooner; the worker already
    waits and retries), tests with two events of different issues at once, a crash with both workers busy.
  - Alternative (rejected): one event at a time; spec 8 would keep the workspace lock and drop the queue and its
    comment.
- **WG2 The queued comment names the issue being coded** (overview D11, row 21; spec 13's "Agreed for later specs").
  - An approval that has to wait gets one comment, linked to its `/approve`: "⏳ [Your `/approve`](…) counts. The bot
    codes one issue at a time and is coding #1 now; 1 more approval is ahead of this one. This issue's code starts
    by itself, so there's nothing to do."
  - The link to #1 adds one line to #1's timeline ("the bot mentioned this issue in #2"); accepted, it tells people
    what they wait for.
  - No second comment when the code starts: `status: executing`, `bot: working` and the 🚀 on the `/approve` show it
    (WG8). No comment when the approval doesn't wait.
  - Alternative (rejected): "is coding another issue" (no link).
- **WG3 Leftover changes in a run's worktree stop the run; `/retry` continues it after cleaning** (answers spec 5's
  "Agreed for later specs": `WS_DIRTY` is retryable).
  - Only the bot writes in its worktrees, so uncommitted changes there mean a job crashed halfway or someone edited
    files by hand. The bot never discards them and the job doesn't start.
  - The run stops (`needs-human`) with one comment naming the folder and listing the files (changed, new), how to
    clean, and `/retry`. With one worktree per run (WG4), only the run's own worktree can block it, never another
    issue's.
  - Alternative (rejected): keep the approval waiting and start by itself once the worktree is clean (the bot
    checking every 30 s); a stuck queue could go unnoticed.
- **WG4 One worktree per run, with a lifecycle written down** (replaces the idea doc's "one persistent worktree
  reused for every job", 2026-11-06; the developer: "It is important to define clearly what will be kept and when it
  is going to be removed").

  | What | Created | Removed |
  |---|---|---|
  | The run's worktree (folder `42-run-2`), with its `node_modules` and the env file's copy | when the run's coding job starts | **by the bot** when the job ends with nothing left uncommitted (the PR opened, a red run's local commit, or a stop before any change). **Kept** when it holds uncommitted changes (a crash), so a person can look at them; then removed by that person |
  | The run's branch (`agent/42-run-2-…`, WG9) | by the Coder's first commit (spec 9), so a run that stops before coding leaves no branch | **never by the bot**: it stays in the developer's clone until they delete it |
  | The branch on GitHub | at the push (spec 9) | **never by the bot**; GitHub can delete it when the PR is merged (a repo setting) |
  | The developer's clone, branches, `origin`, git settings | — | never touched |

  - A restart gets a new worktree, like a new branch (new run number). A crash affects only its own run.
- **WG5 Each new worktree installs from scratch.** It has no `node_modules`; the setup command (`npm ci`) installs
  exactly what the lockfile says, after the checkout (overview F5), on every job.
- **WG6 The target repo's local env file: made by hand, copied into each new worktree, never committed, never read by
  the model** (the developer chose "the simplest one" after two richer designs, 2026-11-27).
  - Many projects need a few local variables to run their tests, in a `.env` each developer creates by hand next to
    their clone and git ignores. A worktree gets only committed files, so the bot's worktree would lack it.
  - Two settings in the bot's `.env`: `WORKSPACE_ENV_FILE` (a file the developer creates by hand, outside every repo
    and worktree, e.g. `~/.config/sdd-agent/sdd-agent-sandbox.env`; empty = none) and `WORKSPACE_ENV_FILE_NAME` (the
    name the copy gets in the worktree, `.env` by default; e.g. `.env.test`, `apps/web/.env.local`). The bot never
    takes a file from the developer's clone on its own. The sandbox needs none: `WORKSPACE_ENV_FILE` stays empty.
  - Never committed, two guards in code: the bot's own git commands ignore that name (an extra ignore file passed per
    command; the target repo's `.gitignore` and the developer's clone don't change), and every commit the bot makes
    is refused if the file is in it (the case of a repo whose `.gitignore` un-ignores the name). Not a git hook:
    hooks live in the clone's `.git` folder, shared with the worktrees, so a hook would also run on the developer's
    own commits.
  - Never read by the model: the Coder's file tools refuse that file by its configured name (spec 9; spec 12's read
    tools already hide `.env` files); its values (at least 8 characters) are blanked in every command output the
    bot stores, logs, posts or (spec 9) gives the model: `[REDACTED: env NAME]`. Honest limit: the tests run with
    those values, so code the Coder writes could print one in a disguised form that the blanking misses; the file
    holds test credentials only, never production ones (the setup guide says so).
  - The bot's own `.env` (Google key, App key, database) never reaches any command: each command gets a minimal
    environment built in code (WGW8).
  - Rejected (2026-11-27): the values in the code host's secret store (GitHub, Azure DevOps and Bitbucket never
    return a secret's value through their API; only their own CI runners get it); comparing the file with the
    repo's `.env.example` (too complex for the MVP); a `.gitignore` step for the developer; a git hook.
- **WG7 Commit and push are built in spec 8 and proven with `npm run workspace:smoke`.**
  - The script takes the workspace, creates a worktree from `main`, commits one file as `<app>[bot]` on a
    `smoke/workspace-<time>` branch, pushes it to the sandbox with a fresh token, checks that no token was written to
    git's settings and that the developer's clone didn't change, then removes the worktree. The developer deletes the
    smoke branch afterwards (or I do, with their OK).
  - The automated tests need no network, GitHub or token: each creates a throwaway repo and a local folder that
    plays the remote. The smoke checks only what GitHub alone can answer (which header form it accepts for the App's
    token, the commit shown as the App), like `github:smoke` and `llm:smoke`; it is not part of `npm test`.
  - Alternative (rejected): commit and push built and first seen in spec 9, on a real PR.
- **WG8 The working sign shows as soon as the coding job takes the workspace** (extends spec 13's BF2, "only before a
  model call").
  - Preparing (fetch, worktree, `npm ci`) takes from seconds to a few minutes with no model call. The job calls
    spec 13's `working()` before its first git command: 🚀 on the `/approve` and `bot: working` on the issue, kept
    through the Coder (spec 9) until the job ends. `status: executing` follows once the worktree is ready. A queued
    approval gets the sign when its turn comes.
  - Alternative (rejected): the sign only at the Coder's first model call.
- **WG9 The branch name: `agent/<issue>-run-<n>-<slug>`**, e.g. `agent/42-run-2-split-a-bill-evenly` (overview F6;
  spec 5: it uses `Run.number`).
  - The slug is the issue title at the first commit: accents dropped, lowercase letters, digits and hyphens only, at
    most 40 characters; `agent/42-run-2` when nothing is left. GitHub's own "Create a branch" button does the same
    (`42-split-a-bill-evenly`). A restart never reuses a branch; the bot never resets one.
  - Alternative (rejected): numbers only.
- **WG10 Usage data: one row per coding job in `workspace_jobs`, with the wait** (the developer: "If the run is not
  running because another run is, I need to know and log when it is started").
  - The row is created when the approval reaches the queue, so "who is waiting right now" can be queried too. It holds
    what started it, the wait (`queued_at`, `waited_for`, `ahead`, `started_at`), what preparing cost (the base
    commit, the seconds of each part, the setup result) and how it ended (outcome, worktree removed or kept). Spec 9
    adds the Coder's part.
  - Two log lines: `#2 run 1: queued behind #1 run 2 (1 ahead)` and `#2 run 1: took the workspace after 14 min 3 s`.
  - No `db:` command (the developer's dashboard, later).
- **WG11 Reading the repo from a local copy becomes a new spec 15 (`local-repo-reads`), built after spec 10**
  (spec 11's SD13; spec 7's deferred code search).
  - Grill Me, Spec and Plan keep reading through GitHub's API. Spec 15 would read the same files at the same commit
    from a local copy the bot fetches (the logic stays behind `RepoProvider`; what moves is where the bytes come
    from), never waiting for a coding job. Its starting list: every repo read (step skills, `workflow.json`,
    `AGENTS.md`, repo skills, the Spec/Plan read tools, the "files changed since" comparison); where GitHub's API and
    git answer differently (files over 1 MB, a comparison cut at 300 files, a cut tree listing, renames, symlinks);
    code search for Spec and Plan; other git hosts (Bitbucket, Azure Repos). An overview decision (D35) names it.
  - Alternative (rejected): in spec 8 (too big; five built specs touched for no change on GitHub).

### Decided after the review (interview 2026-11-28, confirmed)

- **WG12 An approval whose run is stopped keeps waiting, silently; `/retry` continues both** (review point 1).
  - Example: 10:00 #2's `/approve` waits (the bot is coding #1). 10:05 someone comments on #2; the comment arrives,
    but when the bot processes it, GitHub's API answers with errors three times (or the Mac's network drops), so the
    run stops (`needs-human`, row 28: any failure after the claim stops a running run). 10:20 #2's turn comes.
  - As first written, the waiting `/approve` would get "has nothing to approve now: run 1 is stopped" and be lost;
    `/retry` re-runs only the failed comment (`RunService.acceptRetry` re-queues `Run.stopEventId`), the run ends in
    `ready-for-dev` with nothing queued, and a new `/approve` gets "already approved": only a restart would help.
  - Now (new row 40): at its turn (`workspaceTurn`), an approval whose run is stopped goes back to the queue, parked:
    the coding worker skips it, nothing is posted, its row stays open. `/retry`, in the same transaction that re-queues
    the stop's event, releases the issue's parked approvals, which then wait for the workspace as before (the queued
    comment, if any, was already posted). A restart or a cancel drops them (WGW12). A `/retry` refused (e.g. written
    before the stop) changes nothing.
  - Alternative (rejected): drop the approval with a reply, and accept a new `/approve` in `ready-for-dev` after
    `/retry` (an extra comment and an extra action for people).
- **WG13 The commands the developer configures run with the developer's own settings; the bot's own git stays
  isolated** (review point 6).
  - The setup command (`npm ci`) runs as the developer's macOS account, as if they typed it: npm reads `~/.npmrc`
    (e.g. a company registry token), and a dependency fetched with git uses the developer's git settings and keys
    (their SSH agent is passed, WGW8). The developer: "I can't cover every scenario but I can trust the developer
    configuration of the machine where the bot will live." The setup guide says so.
  - The bot's own fetch, commit and push stay isolated (WGW5, WGW6: the App's token, `<app>[bot]`). To keep that true,
    the startup check refuses a clone whose own `.git/config` (standard git: each clone's settings, shared with its
    worktrees) would reroute them: a URL rewrite for `https://github.com/` (`url.*.insteadOf`, `url.*.pushInsteadOf`),
    an extra header for it (`http.*.extraheader`), certificate checks off (`http.sslVerify`). The sandbox clone has
    none (checked 2026-11-28: `origin` and branch entries only).
  - The goal is to run the bot in Docker (the developer, 2026-11-28: "Goal is moving everything to docker so nothing
    should be too dangerous"), where its commands see only the container. Until then the risk is accepted. Spec 9's
    interview decides how much of the account the Coder's commands may use: model-written code runs there (a test
    could start `git push` with the developer's SSH key; the model has no git tool, but its code can run git).
  - Alternative (rejected for now): switch off the developer's git and npm settings for every command (a company repo
    with private packages or git dependencies would fail its setup).

### Decided while writing (to review)

- **WGW1 Every last approval goes through the queue; the normal worker never codes.**
  - The `workspace` handler's `claim` op, run by the normal worker, always hands the event to the coding worker,
    even when the workspace is free (the coding worker then takes it within a second). So a coding job never blocks
    the normal worker, whatever the timing.
  - The outcome `WS_BUSY` (overview §3) becomes `WS_QUEUED`: "handed to the coding worker". The router's
    `wait-workspace` action ends the event's pass as `WAITING_WORKSPACE` (a new event status and a new worker
    result); the event is not finished, so spec 13's sign and wait times don't end there.
  - The queued comment is posted only when the approval has to wait: another job holds the workspace, or older
    approvals wait.
- **WGW2 Approval order.** The coding worker takes the waiting event with the oldest `received_at` (the `/approve`'s
    arrival) ~~whose `available_at` has passed, as the normal worker does with `PENDING` events~~ (2026-11-29, plan
    WP32, confirmed: that isn't parked, WG12). A `/retry` re-queues the same `/approve`, so it comes first again by
    that time. ~~An event in a short wait (5 s for a busy issue, 5–30 s before a retry) may be passed by the next one
    (2026-11-27, review: "keeps its place" contradicted the rule).~~ 2026-11-29, plan (WP32, confirmed): an event in a
    short wait (5 s for a busy issue, 5–30 s before a retry) keeps its place: the coding worker waits for it instead of
    taking a younger one, which waits ≤ 30 s more and still gets its queued comment (one ahead). Passed, the older one
    would wait a whole job with no comment (the comment is posted only at a hand-off). The queue table's "keeping its
    place" stands.
- **WGW3 The workspace lease belongs to the coding worker's pass.**
  - One row (`workspace`): the event holding it, its task, when it was taken, when it expires
    (`WORKSPACE_LEASE_SECONDS`, 300; renewed every third of it while the pass runs). The coding worker claims it with
    one atomic update before processing the event, and releases it when the pass ends, whatever happened.
    2026-11-29, plan (WP11): claim, then take: the coding worker first turns the event `PROCESSING` with a guarded
    update, then claims the lease for it; a refusal puts the event back unchanged (the attempt taken back) and ends
    the drain. So a live job's holder is always a `PROCESSING` event, and the rule below can't free a lease between a
    take and its claim. (WP15) The claim is one `INSERT … ON CONFLICT (id) DO UPDATE … WHERE <free>`, so no row is
    seeded; renew and release match the holder.
  - It is free when empty, expired, held by the same event (a retried pass), or held by an event that isn't
    `PROCESSING` (after a `kill -9`, ~~the startup reset made that event `PENDING`~~ 2026-11-29, plan WP1: the
    startup reset put that event back in the queue; spec 13's `claimIdle` rule). 2026-11-29, plan (WP15): "an event
    that isn't `PROCESSING`" counts only for a holder that is a `webhook_events` row: the smoke's holder isn't one, so
    it is free only once expired (the smoke renews its own lease, so a coding job waits while it runs).
  - 2026-11-29, plan (WP1, confirmed): a coding job's approval goes **straight back to the coding queue**. A shutdown
    puts its own event back (`WAITING_WORKSPACE`, the attempt taken back, WGW27); after a `kill -9`, the startup reset
    puts the workspace lease's holder back as `WAITING_WORKSPACE` when it is still `PROCESSING` (a crash after its
    final status leaves it as it is), and every other `PROCESSING` event becomes `PENDING` as before. At its turn the
    queue's rows apply: an issue closed meanwhile gets WGW13's retryable stop, and reopen + `/retry` continues.
    (Rejected: back as `PENDING` to the normal worker, which answers a closed issue's `/approve` with spec 5's "Reopen
    the issue, then comment `/approve` again", and the new `/approve` then gets "already approved": a dead end.)
  - 2026-11-29, plan (WP2, confirmed): the turn **keeps the access the approval had when it was handed off**: the
    coding worker's pass reads the event's input again from its stored payload (intake's payload rules, no
    `getAccessLevel` call), then the router as for any event. A GitHub failure after that point is row 28's retryable
    stop with its comment. (Rejected: intake again, so a sender who lost Write meanwhile gets spec 2's "only Approvers
    can approve" after the queued comment told them it counts, and a GitHub outage at the turn ends the event `FAILED`
    with no stop, IA9.)
  - 2026-11-29, plan (WP33, confirmed): two app instances on one database aren't supported (edge cases): the second
    one's startup reset would take the first one's live events, and both could code one run.
  - ~~The handler acts on it: run by the normal worker, the event doesn't hold the lease → hand-off; run by the coding
    worker, the event holds it → prepare.~~ (2026-11-27, review: after a crash the startup reset makes the job's event
    `PENDING`, the normal worker takes it, and the lease row still names that event, so the normal worker would
    prepare and code.) The handler acts on which worker runs it, passed explicitly: the coding worker's pass sets
    `workspaceTurn` (on the step context and the router's state), only after it took the lease. Without it, the
    handler hands off; with it, it prepares. Rows 38 and 39 read the same flag.
  - A pass that finds its issue's session lease taken (another event of the issue is being processed) goes back to
    the queue for 5 s; nothing of the job starts.
- **WGW4 The fetched `main` goes to a hidden ref.** `git fetch --no-tags --no-write-fetch-head <https url>
  +refs/heads/<base>:refs/sdd-agent/base/<base>` in the clone's git folder. The developer's `origin/main`,
  `FETCH_HEAD` and `git branch -a` never change; the objects land in the shared object store, as with any fetch.
- **WGW5 Git runs isolated from the developer's git settings.**
  - Every git command: `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` (no global or system settings: no
    `user.*`, no credential helper such as macOS's `osxkeychain`, no signing, no `url.*.insteadOf`), `GIT_TERMINAL_PROMPT=0`;
    and, per command, `-c core.hooksPath=/dev/null` (no hooks), `-c credential.helper=` (none),
    `-c commit.gpgsign=false`, `-c core.fsmonitor=false`, `-c gc.auto=0`, `-c maintenance.auto=false`,
    `-c core.excludesFile=<the bot's ignore file>` (WG6). 2026-11-29, plan (WP37, confirmed): and
    `-c core.attributesFile=/dev/null`. Git reads `~/.config/git/attributes` (and `~/.config/git/ignore`) by default
    even with no global config file, so a developer's global attributes (`* eol=crlf`, a filter or diff driver name)
    would reach the bot's checkout, status and commits; the ignore file is already replaced by the bot's.
  - The clone's own settings still apply (a worktree shares them), so startup refuses a clone whose settings would
    reroute the bot's fetch or push (2026-11-28, WG13: `url.*.insteadOf` and `url.*.pushInsteadOf` for
    `https://github.com/`, `http.*.extraheader`, `http.sslVerify`): they could send it elsewhere, or with the
    developer's SSH key. Everything else in the clone's settings is the developer's and is used as it is.
  - These settings are for the bot's own git commands only; the commands the developer configures run with the
    developer's settings (WG13).
- **WGW6 The token travels in the one command's environment, as GitHub's `x-access-token` header.**
  - Each network command (fetch, push) asks `RepoProvider.getPushCredentials()` for a new token (spec 3, G8: the
    target repo only, `contents: write`) and passes `http.https://github.com/.extraheader=AUTHORIZATION: basic
    <base64(x-access-token:<token>)>` through `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0`, never as
    an argument (other accounts on the Mac can see arguments in `ps`), never in `.git/config`, the database or the log.
    The smoke confirms GitHub accepts that form (WG7). 2026-11-29, plan: the plan's git probe confirmed it first (an
    `ls-remote`, a fetch and a `push --dry-run`; a wrong token in the header is refused, so the header is what GitHub
    reads); the token was in no `ps` argument listing and in no `.git/config`.
- **WGW7 Every push is guarded in the push function.** Only `agent/*` and `smoke/*` branches, never the base branch,
  never forced (no `+`, no `--force`), and the change (`git diff <base>...<branch>`, the added lines) is scanned first
  with spec 4's scanner plus the env file's values: a find refuses the push with the kinds found, never the value
  (D15, §7 rule 10). Spec 9 turns a refusal into its stop.
- **WGW8 Commands get a minimal environment.** The setup command (and spec 9's commands) get `PATH`, `HOME`, `USER`,
  `LANG`, `LC_ALL` when set, `TMPDIR`, `SSH_AUTH_SOCK` when set (2026-11-28, WG13: the developer's SSH agent, as in
  their terminal), `CI=true`, `NO_COLOR=1`, `TERM=dumb`, and nothing else from the bot's process, whose environment
  holds the bot's `.env` (the Google key, the database, the App key's path). The bot's own git commands get the same
  without `SSH_AUTH_SOCK`, plus WGW5's and WGW6's variables. 2026-11-30, build (Hugo's choice at Checkpoint 3): and
  `LC_ALL=C`, over the developer's `LANG` and `LC_ALL`, so git's messages stay English: WGW26's refusal texts
  (`couldn't find remote ref`, `[rejected]`, `could not read Username`) are matched in English, and a git that
  translates (Homebrew's, a Linux one) would turn a refusal into a retried "network" failure with a vaguer stop. The
  setup command keeps the developer's language: people read its output, the bot matches nothing in it.
- **WGW9 The setup command.**
  - `WORKSPACE_SETUP_COMMAND` is split on spaces into a program and its arguments, run with ~~`execFile`~~ `spawn`
    (no shell), in the run's worktree, with WGW8's environment, for at most 15 minutes (a constant). Empty = nothing
    runs.
    2026-11-29, plan (WP18): `spawn` (`shell: false`, what `execFile` does underneath) reads the output as a stream and
    keeps only its tail (`execFile` buffers everything and kills the command past `maxBuffer`). The command runs in
    its own process group, and every kill goes to the group (npm's own children too): at 15 minutes `SIGTERM`, then
    `SIGKILL` 10 s later. A signal the bot didn't send: `SIGTERM`, `SIGINT` or `SIGHUP` (a `nest start --watch` reload
    signals every child of the app before the app, Ctrl+C) interrupts the pass (an `InterruptedError`: back in the
    queue, never `WS_SETUP_FAILED`); any other (`SIGKILL` from the system) is a transient error ("the setup command was
    stopped by `SIGKILL`, not by the bot"), so three in a row end in row 28's stop.
  - It fails (exit code ≠ 0, or the time is up) → the outcome `WS_SETUP_FAILED` (new row 41): the run stops, retryable
    (`workspace-setup`), with one comment that shows the command's last 20 lines. ~~The output is not posted on
    GitHub~~ (2026-11-29, write-time interview: the developer chose to post it, option B; my draft kept it in the log
    and the job row only, because only the person running the bot can fix it and outputs hold local paths). The lines
    are the job row's (each cut at 300 characters, 4,000 in all), with the env file's values blanked, then scanned,
    and local paths shortened (the home folder → `~`, the worktrees folder → `<WORKSPACE_WORKTREES_PATH>`, WGW20); they
    sit in a code fence longer than any run of backticks in them, so nothing in them is a mention, a link or Markdown.
    Example:

    > ⚠️ **Run 1 stopped before coding:** the setup command `npm ci` failed (exit code 1) in the bot's worktree
    > `7-run-1`. Its last lines:
    >
    > ```text
    > npm ERR! code E404
    > npm ERR! 404 Not Found - GET https://registry.npmjs.org/split-the-bill-utils - Not found
    > npm ERR! A complete log of this run can be found in: ~/.npm/_logs/2026-11-29T10_00_00_000Z-debug-0.log
    > ```
    >
    > - Fix it on the bot's machine (the command is `WORKSPACE_SETUP_COMMAND`), then comment `/retry` to continue
    >   run 1.
    > - To start again from scratch: remove the `workflow: code-only` label and add it again.

    No output → "(no output)"; the time ran out → "didn't finish within 15 minutes". The folder is removed when clean.
  - It changes files in the worktree (e.g. `npm install` rewriting the lockfile) → `WS_SETUP_FAILED` too
    (`workspace-setup-changed`), naming up to five files: "the setup command `npm install` changed files in the bot's
    worktree `7-run-1`: `package-lock.json`. The Coder would commit them, so the bot didn't start. Use a command that
    changes nothing (e.g. `npm ci`), then comment `/retry` …". The folder is kept (it has changes).
  - Like `WS_DIRTY`, a retryable stop with the step's own body; spec 5 adds the restart line (row 22's note).
- **WGW10 A run's existing worktree.** The folder `42-run-2` exists when an earlier pass of the same run crashed
  (a clean end removes it). Uncommitted changes → `WS_DIRTY` (WG3). Clean → removed and created again from a fresh
  fetch, so a retried job starts from today's `main` (a branch the old one had is kept: refs aren't in the folder).
  A folder of that name that isn't one of the clone's worktrees → stop at `workspace`, retryable
  (`workspace-folder`): "move it away, then `/retry`". ~~`git worktree prune` runs first (folders a person deleted).~~
  2026-11-29, plan (WP36): no `git worktree prune`, which also drops the developer's own worktree entries whose folder
  is missing (a disk that isn't mounted): when the run's own folder is missing but still registered (`prunable` in
  `git worktree list --porcelain`), `git worktree remove <that folder>` clears only that entry (checked on git
  2.50.1). (WP34) A setup command left running by a `kill -9` keeps writing into the folder (npm writes by absolute
  path): while it runs, its process id and start time sit in `<WORKSPACE_WORKTREES_PATH>/.sdd-agent/<folder>.setup`
  (removed when it ends); before a pass touches the run's folder, a recorded command still alive with the same start
  time gets its group killed (`SIGTERM`, `SIGKILL` 10 s later), so a reused process id is never killed.
- **WGW11 Until spec 9, the run stops at `code`; its `/retry` goes back to the workspace.**
  - `WS_CLAIMED` → `executing` → the `code` call → spec 5's `step-not-built` stop: "⚠️ Run 2 stopped at step `code`:
    this version of the bot has no `code` step yet. (`step-not-built`)". The pass ends: the worktree is clean, so it
    is removed.
  - The stop happened in `executing`, so `/retry` restores `executing` and re-queues the `/approve`. Today that event
    would get "has nothing to approve: run 2 is writing the code" and the run would stay `executing` with nothing
    running. ~~New row 37: in `executing`, the event the run last stopped on (`Run.stopEventId`, kept by `/retry`),
    re-run after `/retry`, …~~ (2026-11-27, review: the same happens without `/retry`, when GitHub fails on the
    `executing` label right after the database says `executing`, or the app crashes there: the worker's retry finds
    `executing` and gets the same reply.) New row 37: in `executing`, the `/approve` that made the run's last approval
    (spec 7's `approveEventId`), re-run for any reason (a worker retry, a crash, `/retry`), sets `ready-for-dev` and
    goes back to the workspace claim. Its turn then follows the normal path (spec 7's gate lets it through), and the
    label says `ready-for-dev` while it waits. Spec 9 replaces row 37 with its own retry and interrupted rules.
- **WGW12 A run cancelled or restarted while its approval waits drops the approval at once.** In the same
  transaction as the run's end (`RunService`, as it re-queues a `/retry` today), `EventsService` ends the issue's
  `WAITING_WORKSPACE` events `IGNORED` (`run-ended`): one run at a time per issue, so they are this run's, and the
  coding worker can't take one after the run ended. The workspace handler's cancel hook (spec 5, RL18) then ends their
  job rows `dropped` and adds one line to the run-ended comment: "Its approval was waiting for the workspace and no
  longer counts." (the same line when the hook is asked again, plan Q1). Nothing else is posted. Each table is written
  by its owner (overview §6).
  - 2026-11-29, plan (WP25): which rows: the run's open rows whose event is `IGNORED` (`run-ended`), dropped by this
    cancel, or that never took the workspace (`started_at` null: a hand-off whose event failed). A row a coding pass is
    finishing has `started_at` set and an event that isn't `IGNORED` (`run-ended`). A pass that ended before its
    handler ran (a wait, a park, rows 38 and 39, stale) also has `started_at` null, so the hook and that pass's end may
    both end the same row: the second write changes nothing (WGW17). The hook runs no git: a folder of the run left by
    a crashed pass is recorded `kept` (a person's to remove, listed at startup), else `none`.
  - 2026-11-27, review: an event the coding worker took just before the cancel isn't `WAITING_WORKSPACE` any more, so
    the drop misses it; its pass then finds no current run and spec 7 would answer "has nothing to approve: this
    issue has no run", a second answer. New row 39: at its turn (`workspaceTurn`), an approval whose issue has no
    current run ends `IGNORED` (`run-ended`), silently, its row `dropped`; one whose issue has a newer run is stale
    (R1), silently too.
- **WGW13 An issue closed while its approval waits: a retryable stop when its turn comes** (new row 38; confirmed
  2026-11-29, write-time interview; rejected: the approval waits silently and starts when the issue is reopened, which
  needs the bot to route "issue reopened" and starts coding on a reopen).
  - Spec 5 (D26, RL19) would answer the waiting `/approve` "this issue is closed, so `/approve` did nothing", and after
    reopening, a new `/approve` would get "already approved": a dead end. Instead: "⚠️ Run 2 stopped at step
    `workspace`: this issue was closed while its approval waited for the workspace. Reopen it first. (`issue-closed`)"
    with spec 5's `/retry` and restart lines. `/retry` on a closed issue already gets spec 5's "reopen first" reply.
  - 2026-11-29, plan: an `/approve` on a closed issue in the normal worker keeps spec 5's reply (RL19); with WGW3's
    WP1 a coding job's approval never comes back that way.
- **WGW14 The queued comment's other forms.** None ahead: "… is coding #1 now. This issue's code starts right after
  it, so there's nothing to do." The holder can't be named (~~another app instance on the same database,~~ 2026-11-29,
  plan WP33: not supported; the smoke, or a job that crashed): "… is busy with another coding job". After a `/retry`
  (the re-queued `/approve`): "⏳ Run 2 continues after the bot's current coding job (#1) …", without "Your
  `/approve` counts". One comment per queue entry (marker per job row), posted with the two-transaction pattern (D13). 2026-11-27, review: "ahead" counts the waiting events
  received before it, whatever their `available_at`; a queue entry gets its comment the first time it has to wait,
  also when that is on its way back after a crash (it had none before), never a second one.
  - 2026-11-29, plan (WP4): two more forms. No job running yet, N ahead (the second between a hand-off and the coding
    worker's claim): "⏳ [Your `/approve`](…) counts. The bot codes one issue at a time; 1 approval is ahead of this
    one. This issue's code starts by itself, so there's nothing to do." After a `/retry` ("Run 2 continues after …",
    no link): the holder not named, "… the bot's current coding job"; no job yet, "… the approvals ahead of it"; each
    ends like the first forms. The `/retry` forms are used when the event already has an ended job row (WP28). The
    marker is `<!-- sdd-agent:workspace-queued:<job id> -->`; plain text instead of the link when the event has none
    (spec 2's signed test requests).
  - 2026-11-29, plan (WP24): "ahead" skips parked approvals (WG12). The approval has to wait when another event holds
    the workspace (its event `PROCESSING`, the lease not expired), or another event has an open job row and is
    `PROCESSING` (a coding pass between its claim and its take holds nothing yet), or one is ahead. The holder named
    is the lease's, else that `PROCESSING` row's run, and never this event itself (a `/retry` landing while the coding
    worker still ends the same `/approve`'s pass must not get "is coding #A now" on #A).
- **WGW15 Startup checks** (the app refuses to start with one message naming the setting; nothing is created before
  the checks pass, except the worktrees folder):
  - git 2.32 or newer (the first that lets the bot turn off global settings, WGW5);
  - `WORKSPACE_REPO_PATH`: absolute, a git working tree (not bare), one of whose remotes is `TARGET_REPO` (HTTPS or
    SSH form; protects against a path to the wrong repo, e.g. this bot repo); none of WG13's rerouting settings in
    its own `.git/config` (WGW5);
  - `WORKSPACE_WORKTREES_PATH`: absolute, outside the clone and outside any git working tree; created when missing;
  - `WORKSPACE_ENV_FILE`: when set, absolute, a readable file outside the clone and the worktrees folder;
    `WORKSPACE_ENV_FILE_NAME`: a relative path, no `..`, not under `.git`; 2026-11-29, plan (WP19): letters, digits,
    `.`, `_`, `-` and `/` only, so the bot's ignore line `/<name>` needs no escaping (`apps/web/.env.local` is
    accepted, `.env test` refused);
  - `WORKSPACE_SETUP_COMMAND`: no shell operator (`;`, `|`, `&`, `<`, `>`, `$`, `` ` ``, quotes, newlines);
  - then one line: the git version, the clone and its repo, the worktrees folder, the kept worktrees by name.
  - 2026-11-29, plan (WP22): the exact rules. A `WorkspaceStartupError`, caught in `main.ts` like
    `GitHubStartupError` (one line, exit 1). Every "outside" and "inside" check compares real paths (`/var` is
    `/private/var` on macOS). The rerouting check reads the clone's settings with the bot's isolation (includes
    followed) and refuses a `url.<x>.insteadOf` or `url.<x>.pushInsteadOf` whose value is a prefix of the push URL
    `https://github.com/<TARGET_REPO>.git`, any `http.extraheader` (scoped to `https://github.com…` or unscoped), and
    `http.sslVerify` false for it. The checks that need no git and no file (absolute paths, the setup command, the
    lease seconds, the env file's name) are the configuration schema's (`src/config/env.schema.ts`), the others run at
    startup.
- **WGW16 Names.** The run's folder is `<issue>-run-<n>` (`42-run-2`) in `WORKSPACE_WORKTREES_PATH`. The slug (WG9):
  Unicode decomposition with the accent marks dropped, every run of other characters → one hyphen, no leading or
  trailing hyphen, cut at the last hyphen before 40 characters (or at 40), checked with `git check-ref-format
  --branch` before use.
- **WGW17 `workspace_jobs`: one row per queue entry.** A crashed pass's event comes back through the queue and continues
  its open row (no second queued comment); a `/retry` makes a new row. Outcomes: `ready` (handed to the Coder),
  `dirty`, `failed` (with the cause), `dropped` (its run ended while it waited), `ignored` (stale), `closed`; spec 9
  adds its own.
  - 2026-11-29, plan (WP1): a crashed pass's event comes back straight to the coding queue (WGW3). (WP13) Which row a
    hand-off uses: the event's open row when it never took the workspace (`started_at` null: a hand-off retried, or a
    crash between the coding worker's claim and its take); a new row when the open one has `started_at` (a `/retry`
    landing while the coding worker still ends that same `/approve`'s pass, which ends its own row). Every end write is
    `… WHERE ended_at IS NULL`, so a second one changes nothing. The outcome: the handler records `ready`, `dirty` or
    `failed` + cause in the pass; otherwise it follows from what the pass left: the run stopped on this event →
    `closed` (`issue-closed`) or `failed` with its cause; `IGNORED` (`run-ended`) → `dropped`; another `IGNORED`
    (stale) → `ignored`; `FAILED` → `failed` with the run's stop cause or `internal-error`. A pass that isn't final
    changes no column (WGW19).
- **WGW18 `WORKSPACE_WORKTREE_PATH` becomes `WORKSPACE_WORKTREES_PATH`:** the folder holding the run worktrees (the
  overview's name described one worktree; no code uses it yet).
- **WGW19 The job's end runs in the coding worker,** after every pass (done, ignored, failed or stopped): the row's end
  and outcome, the run's folder removed when it is a clean worktree (`git worktree remove`, never `--force`) or kept,
  the lease released, then the next waiting approval. A pass that never ends (the app killed) leaves its folder to
  the next pass of that run (WGW10) or to a person. 2026-11-27, review: a pass that goes back to the queue (its
  issue busy, a transient error before its retry) only releases the lease; the row stays open and the folder as it
  is, for the next pass.
- **WGW25 A final failure's stop is written while the job still holds the issue's lease** (2026-11-27, review).
  - Today the job releases the issue's session lease, then the worker calls the failure hook, which claims it again
    to write the stop (row 28); if another event holds it then, the event "stays FAILED without a stop" (spec 5, plan
    P10, which assumed only a second app instance could take it). With two workers, an event of the same issue waiting
    in its 5 s cycle can take the lease in that gap: no stop comment, and the run sits in `ready-for-dev` or
    `executing` with nothing running.
  - Now the router applies the worker's failure rule (permanent, or the last of 3 attempts; one function in
    `src/events` that both use) inside the job: a final failure's stop is saved and posted before the lease is
    released. The failure hook keeps the failures before the claim (intake) and spec 13's sign; for a run already
    stopped it does nothing more.
  - 2026-11-29, plan (WP35): the sign comes off inside the lease too, right after the stop (the failure hook claims
    the lease again and could lose it to the waiting event, leaving `bot: working` for that event's pending removal);
    the hook still does it when it can (it is idempotent). (WP10) An `InterruptedError` (a shutdown, a signal the bot
    didn't send) is never a final failure, so a shutdown on a third attempt stops nothing.
- **WGW26 Errors of the workspace step** (2026-11-27, review). A `WorkspaceError` (a `StepConfigError`: permanent, the
  event fails at once, never 3 × 15 minutes of `npm ci`) carries a cause and a message the stop comment may show;
  `stopCauseOf()` maps it (spec 5). Causes: `workspace-fetch` (GitHub refused the fetch), `workspace-folder`,
  `workspace-push` (spec 9). ~~`workspace-setup`, `workspace-setup-changed`~~ (2026-11-29: the setup command's stops
  carry its output, so they are the outcome `WS_SETUP_FAILED` with a body, WGW9). A network error stays a transient
  `ProviderError` (retried, then `provider-error`).
  - 2026-11-29, plan (WP16): `WorkspaceError` lives in `src/contracts/workspace-error.ts` (`stopCauseOf()` in
    `src/workflow` reads it, and `WorkflowModule` never imports `src/workspace`), extends `StepConfigError` and carries a
    `code` (not `cause`: every `Error` has one) and a message safe to post. Codes: `workspace-fetch`,
    `workspace-folder`, `workspace-push`, and `workspace-env-file` (a commit that holds the env file, WG6; no stop
    until spec 9 commits).
  - 2026-11-29, plan (WP6): the two messages (spec 5's failure format adds "Fix the cause, then comment `/retry` …"
    and the restart line), never git's own error text (it may hold paths). `workspace-fetch`: "⚠️ **Run 2 stopped at
    step `workspace`:** GitHub refused the bot's fetch of `main`: the branch doesn't exist or the App can't read the
    repo. (`workspace-fetch`)". `workspace-folder`: "… the folder `42-run-2` in `WORKSPACE_WORKTREES_PATH` isn't one
    of the clone's worktrees, so the bot didn't touch it; move it away. (`workspace-folder`)".
  - 2026-11-29, plan (WP17): the fetch's classifier reads git's error text (the plan's git probe, run on GitHub that
    day): `couldn't find remote ref`, `Repository not found`, `could not read Username` (how a token GitHub refuses
    shows: with no credential helper and no prompt, git can't ask for another credential), and, not seen but kept,
    `returned error: 403`, `returned error: 404`, `Authentication failed`, `Invalid username or token` → permanent
    `workspace-fetch`; anything else (DNS, a refused connection, a time-out, 5xx) → transient.
- **WGW27 A shutdown doesn't wait for a coding job** (2026-11-27, review). `npm run dev` restarts on every file change,
  and a job can take many minutes. On shutdown the coding worker stops the running command (`SIGTERM`, `SIGKILL` 10 s
  later) and stops claiming; ~~the event is `PROCESSING` and comes back at the next start like after a crash
  (WGW10)~~ 2026-11-29, plan (WP1, confirmed; WP10, WP18): the kills go to the command's process group, the pass ends
  with an `InterruptedError`, and its event goes back to `WAITING_WORKSPACE` at once (the attempt taken back); the
  job's end runs as after any pass that isn't final (the lease released, the row open).
- **WGW20 Comments never hold a local path.** Folders are named by their name (`42-run-2`) and the setting that holds
  them (`WORKSPACE_WORKTREES_PATH`); the app log and the job row hold the full paths. 2026-11-29 (WGW9 changed): the
  setup command's posted lines get the home folder shortened to `~` and the worktrees folder to
  `<WORKSPACE_WORKTREES_PATH>` (other absolute paths in them are left as they are).
- **WGW21 Spec 13's startup sweep counts `WAITING_WORKSPACE` as unfinished**, like `PENDING` (a waiting approval may
  hold the sign after a pass that went back to the queue).
- **WGW22 The smoke branch** is `smoke/workspace-<UTC yyyymmdd-hhmmss>`; the script prints the commands that delete it
  (local and on GitHub) and never runs them; `-- --branch main` (or any non-`smoke/` name) is refused before git runs.
  2026-11-29, plan (WP26): the branch also stays in the developer's clone (worktrees share branches), so the printed
  commands delete it there and on GitHub. The smoke's holder of the workspace lease is a random id (refused while a
  live job holds the workspace: "stop the app first"), its folder `smoke-<UTC yyyymmdd-hhmmss>`, its one file
  `.sdd-agent-smoke/<time>.md`; its check of the developer's global `user.name` is a plain read with their own
  environment, outside the bot's runner (which hides global settings by design).
- **WGW23 The invariants script** `scripts/workspace-git-invariants.mjs <issues>` (read-only): coding jobs never
  overlap; every job that waited has exactly one queued comment and no other job has one; every ended job's folder
  matches its row (removed: gone; kept: there, with changes); no `extraheader` setting in the clone or any kept
  worktree. Tested that it can fail. 2026-11-29, plan: a `dropped` row's `kept` folder may be clean (WP25: the
  cancel hook runs no git); a fifth check, no parked approval while its run is running (WP3); the started jobs of the
  given issues never overlap any job.
- **WGW24 Module boundaries.** `WorkspaceModule` (`src/workspace`) owns everything that runs git or a command, the
  two tables, the `workspace` handler and the coding worker's hooks. The coding worker's loop lives in `src/events`
  next to the normal one (claiming, retries, results are the queue's business, as today) and calls hooks
  `WorkspaceModule` registers (take the lease, end the job), as `WorkflowModule` registers the processor today (spec
  2, AW5). `WorkspaceModule` imports `EventsModule`, `GitHubModule`, `SecretScanModule` and `WorkflowModule`.
  2026-11-29, plan (WP21): two modules in `src/workspace`. `WorkspaceGitModule`: the runner, worktrees, the env file,
  the setup command, `WorkspaceService`, the lease, the startup checks (imports `GitHubModule`, `SecretScanModule`).
  `WorkspaceModule`: the handler, `WorkspaceJobsStore`, the hooks, the comments (imports `WorkspaceGitModule`,
  `EventsModule`, `WorkflowModule`, `GitHubModule`). The smoke builds a context with `WorkspaceGitModule` only: no
  worker, no handler. (WP10) The hooks are optional in the worker: none registered → no coding loop and one startup
  line saying so; `WorkspaceModule` always registers them, and a second registration throws.

## Behavior

### After the last `/approve` (WG1, WG2, WG8, WGW1–WGW3)

Informative (the text and overview §3's table win):

```mermaid
flowchart TD
    a["Last /approve: the Spec in spec-code, the Plan in full-sdd, the go-signal in code-only"] --> n1["Normal worker: approval saved, status ready-for-dev"]
    n1 --> q{"Another coding job holds the workspace, or older approvals wait?"}
    q -- yes --> qc["One queued comment naming the issue being coded"]
    q -- no --> w
    qc --> w["The event waits: WAITING_WORKSPACE"]
    w --> c1["Coding worker, one job at a time: the oldest waiting approval, once the workspace is free"]
    c1 --> s["Working sign: rocket on the /approve, bot: working"]
    s --> d{"This run's folder already there with uncommitted changes?"}
    d -- yes --> dirty["Stop, needs-human: the files, clean then /retry"]
    d -- no --> f["Fetch main with a fresh token, new worktree 42-run-2, env file, setup command"]
    f --> ok{"Setup passed and the worktree still clean?"}
    ok -- no --> fail["Stop at workspace, /retry after the fix"]
    ok -- yes --> ex["status executing, then the Coder: spec 9; until then a stop at code"]
    dirty --> e["Job end: folder removed if clean or kept, workspace free, next approval"]
    fail --> e
    ex --> e
```

1. **The approval** (normal worker): spec 7's `approve` op saves it; `decide()` sets `ready-for-dev` and calls the
   `workspace` handler (`claim`), as today (spec 13, plan FP4).
2. **The hand-off** (normal worker, the event doesn't hold the workspace lease): the handler opens the event's job row
   (or continues its open one, WGW17); when another job holds the workspace or older approvals wait, it posts the
   queued comment (WG2, WGW14) and records `queued_at`, `waited_for`, `ahead`, and logs `#2 run 1: queued behind #1
   run 2 (1 ahead)`; it returns `WS_QUEUED`. The event's pass ends `WAITING_WORKSPACE`. No 🚀, no label (spec 13:
   the queued comment is its own answer).
3. **The turn** (coding worker): when the workspace lease is free, it takes the oldest waiting event (WGW2), claims the
   lease for it, and processes it as any event, with `workspaceTurn` set (WGW3): ~~intake~~ the event's input read
   again from its stored payload (2026-11-29, plan WP2, confirmed: intake's payload rules, no access check), the
   session lease, the pending side effects, the router. The router finds `ready-for-dev` with every approval in, and spec 7's gate lets
   the event through: `done` after a Spec's or a Plan's approval (spec 13 BFW6); in `code-only`, `valid`, and the
   go-signal's `approve` op runs again and changes nothing (it sees its own approval, spec 7 P37) (2026-11-27, review).
   Either way `decide()` calls the `workspace` handler again. Spec 14 asks nothing (UAW8).
4. **The preparation** (the handler, now holding the lease): `working()` (WG8); the row's `started_at`, and `#2 run 1:
   took the workspace after 14 min 3 s` (or `… right away`); ~~`git worktree prune`~~ (2026-11-29, plan WP36: the
   run's own entry only, WGW10; WP34: a setup command left running is killed first); the run's folder (WGW10:
   `WS_DIRTY` if it has changes); the fetch (WGW4, WGW6); `git worktree add --detach <folder> <base commit>`; the env
   file copied (WG6); the setup command (WGW9); the check that the worktree is still clean (`git status --porcelain`
   with the bot's ignore file); the row's base commit and timings; `WS_CLAIMED`.
5. **The code:** `decide()` sets `executing` and calls `code` `start` (row 23). Until spec 9: `step-not-built` →
   spec 5's stop at `code` (WGW11).
6. **The end** (coding worker, WGW19): the row's end, the folder removed (clean) or kept, the lease released, the next
   waiting approval.

The issue's status is `ready-for-dev` from the approval until the worktree is ready, then `executing` (spec 13's
meaning of `ready-for-dev`: every approval is in, the code waits).

#### Two approvals back to back (informative)

```mermaid
sequenceDiagram
    actor Ana
    actor Carla
    actor Ben
    participant N as Normal worker
    participant C as Coding worker
    Ana->>N: /approve on issue 1's Plan
    N->>C: issue 1 waits, the workspace is free
    C->>C: issue 1: sign, worktree 1-run-1, npm ci, the Coder
    Carla->>N: /approve on issue 2's Plan
    N-->>Carla: queued comment on issue 2: the bot is coding issue 1
    Ben->>N: answer on issue 3, Grill Me
    N-->>Ben: next question on issue 3
    C->>C: issue 1's job ends, folder removed
    C->>C: issue 2: sign, worktree 2-run-1, npm ci, the Coder
```

### The run's worktree (WG4, WG5, WGW10, WGW19)

Informative:

```mermaid
stateDiagram-v2
    state "No folder" as none
    state "Created: main's files, env file, setup" as created
    state "In use by the job" as inuse
    state "Kept: uncommitted changes" as kept
    [*] --> none
    none --> created: the run's coding job starts
    created --> inuse: setup passed, still clean
    created --> none: setup failed, nothing changed
    created --> kept: setup changed files
    inuse --> none: job ends, nothing uncommitted
    inuse --> kept: crash, or changes left
    kept --> none: a person cleans or removes it
```

- **Where:** `WORKSPACE_WORKTREES_PATH/<issue>-run-<n>`, a worktree of the clone at `WORKSPACE_REPO_PATH`, detached
  at the fetched commit of `main` (no branch until spec 9's first commit).
- **What it holds:** the committed files of `main` at that commit, the env file's copy when configured, what the
  setup command installs (`node_modules`).
- **What counts as uncommitted:** `git status --porcelain` with the bot's ignore file is not empty: changed tracked
  files and new files git doesn't ignore. Ignored files (`node_modules`, the env file's copy) don't count, and go
  with the folder when it is removed.
- **Removed** (`git worktree remove <folder>`, never `--force`) at the job's end when nothing is uncommitted: the
  normal case after spec 9's green and red runs, and after a stop before any change. **Kept** otherwise; the app log,
  the row and (for `WS_DIRTY`) the stop comment name it; a person removes it (`git worktree remove --force <folder>`
  from the clone, once they've looked).
- **Another run's kept folder never blocks a job:** each run has its own folder.

#### Leftovers after a crash (informative)

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant B as Bot
    participant W as Folder 7-run-1
    B->>W: issue 7's setup command running
    Note over B: the app is killed
    Dev->>W: a file is left in the folder
    Dev->>B: the app is started again
    B->>W: issue 7's job again: uncommitted changes found
    B-->>Dev: stop comment on issue 7: the files, clean then /retry, folder kept
    Dev->>W: removes the file
    Dev->>B: /retry on issue 7
    B->>W: folder clean: removed, created again from a fresh main
```

The `WS_DIRTY` comment (a stop, retryable, WG3):

> ⚠️ **Run 1 stopped before coding:** the bot's worktree for this run (folder `7-run-1` in `WORKSPACE_WORKTREES_PATH`)
> has uncommitted changes, so the bot didn't start. It never discards changes.
>
> - Changed: `src/split.ts`
> - New: `scratch.txt`
>
> - Look at them in that folder, then commit, stash or discard them, or remove the folder (`git worktree remove
>   --force <folder>` from your clone). Then comment `/retry` to continue run 1.
> - To start again from scratch: remove the `workflow: code-only` label and add it again.

At most 20 files are listed, then "and N more". The file names pass the secret scanner at the port, like every comment.
The last line is spec 5's: its stop comment adds it under a work-result body (`workflow-comments.ts`), so the handler's
body ends with the `/retry` line (2026-11-27, review: it was in the body too, which would print it twice).

### The queue (WG1, WG2, WGW1–WGW3, WGW12–WGW14)

- **Who waits:** every event the normal worker handed off (`WAITING_WORKSPACE`), oldest `received_at` first.
- **What people see:** `ready-for-dev`; the queued comment when the approval has to wait; nothing more until its turn
  (then 🚀, `bot: working`, `executing`).
- **While it waits:** a second `/approve` → spec 7's "already approved" reply; `/refresh`, `/restore` → spec 13's
  "comes too late: every approval of run N is in …"; a comment → nothing (row 20); `/retry` → "isn't stopped"
  (RL20). None posts a second queued comment.

| While the approval waits | What happens |
|---|---|
| The `workflow:` label is removed (cancel), or swapped (restart) | WGW12: the run ends; its waiting event ends `IGNORED` (`run-ended`) at once, its row `dropped`; one line in the run-ended comment |
| The issue is closed | WGW13: when its turn comes, a retryable stop `issue-closed`; reopen, `/retry` |
| The run stops (another event of the issue failed) | WG12: at its turn it goes back to the queue, parked, silently; `/retry` continues the stopped step and releases it |
| The app is killed | The event stays `WAITING_WORKSPACE`; at the next start it keeps its place; no second queued comment (2026-11-29, plan WP1: the approval whose job was running comes back to the queue too and, being older, starts first) |
| The coding job ahead crashes | Its lease is free once its event isn't running (WGW3); its event comes back through the queue (WGW17) |
| Its turn comes while another event of the issue is processed | WGW3: back to the queue for 5 s, keeping its place (2026-11-29, plan WP32: younger approvals wait behind it, WGW2) |

### Git as the bot (WG7, WGW4–WGW8)

- **One runner:** every git command is `execFile('git', args, { cwd, env })`, an argument array, no shell, so a value
  from an issue (a title in a branch name) can't become a command. Only `WorkspaceModule` calls it (overview §1).
- **Isolated:** WGW5's settings and WGW8's environment on every git command of the bot; the developer's identity,
  keys, credential helper, signing and hooks are never used by them (the setup command is the developer's, WG13).
- **Fresh token per network command** (WGW6). The fetch and the push each get their own; no other git command gets
  one.
- **Commits as the bot:** `GIT_AUTHOR_NAME`/`GIT_COMMITTER_NAME` = `<app>[bot]`, `GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_EMAIL`
  = `<id>+<app>[bot]@users.noreply.github.com` (spec 3's `getPushCredentials`), set per command, unsigned. The commit
  function (called by spec 9 and the smoke) creates the run's branch at the first commit (`git switch -c <branch>`),
  stages everything (`git add -A`, with the bot's ignore file), refuses a commit that holds the env file (WG6), and
  commits with the given message.
- **Push** (WGW7): `git push <https url> <branch>:refs/heads/<branch>`, its guards first.
- **Never:** `reset --hard`, `clean`, `branch -D`/`-d`, `push --force`, `checkout` or `switch` in the clone, any
  command in the clone's working tree (only `fetch`, `worktree add|remove|prune|list` and `rev-parse` run there, in
  its git folder).
- 2026-11-29, plan (WP31, WP36): **"Never" is enforced in the runner** (deterministic guardrails): in the clone only
  `fetch`, `worktree add|remove|list`, `rev-parse`, `config --get`/`--get-regexp` and `--version`, always through
  `--git-dir=<clone>/.git`; `check-ref-format` anywhere; everything else only inside a folder whose real path is in
  `WORKSPACE_WORKTREES_PATH`; never `reset --hard`, `clean`, `branch -d`/`-D`, `checkout`, `worktree prune`,
  `worktree add|remove` with `-f`/`--force`, or `push` with `--force`/`-f`/`--delete` or a `+` refspec. A refused call
  throws before git runs (a bug, never a stop). (WP17) Time limits: 10 minutes for fetch and push, 2 for the rest; the
  identity only on `commit`; a `GitError` carries the exit code, git's error text and the arguments, never the
  environment.

### Retries and failures

- **Transient** (the network, GitHub's 5xx, a token request): the worker's rule, 3 attempts with 5 s and 30 s
  between; the coding worker puts a retried event back in the queue (`WAITING_WORKSPACE`, WGW2). Then row 28's stop
  (retryable).
- **Permanent** (`WorkspaceError`, WGW26): a fetch GitHub refuses (`TARGET_BASE_BRANCH` unknown, the App lost access), a
  push refused (WGW7, or GitHub's own refusal: a protected branch, a workflow file without the App's `workflows`
  permission), a folder of the run's name that isn't a worktree → a stop at `workspace` (or at `code` for spec 9's
  push), retryable, one comment with the cause (spec 5's format).
- **The worktree's leftovers:** `WS_DIRTY`, a retryable stop with its own body (WG3).
- **The setup command failing, running out of time or changing files:** `WS_SETUP_FAILED`, a retryable stop with its
  own body and the command's last lines (WGW9, 2026-11-29).
- Each stop's comment is spec 5's (`needsHumanMarker`, once per stop), written while the job still holds the issue's
  lease (WGW25); the job's end runs after it.

### Logging

```text
workspace: git 2.50.1 · clone /Users/you/Projects/sdd-agent-sandbox (Hugoer/sdd-agent-sandbox) · worktrees /Users/you/Projects/sdd-agent-worktrees · kept: none
#2 run 1: queued behind #1 run 2 (1 ahead)
#2 run 1: took the workspace after 14 min 3 s
#2 run 1: fetched main at 1a2b3c4 (0.8 s)
#2 run 1: worktree 2-run-1 ready (setup 23 s)
#2 run 1: worktree 2-run-1 removed
#7 run 1: worktree 7-run-1 kept (uncommitted changes)
```

No line holds a token, the env file's values or issue text (titles only through the branch name, after the slug).
2026-11-29, plan (WP30): also `coding worker: WorkspaceJobHooks` (or `coding worker: none registered`, a `log` line,
not an error) next to spec 5's `event processor: …` line, and `#2 run 1: worktree 2-run-1 kept (setup changed
files)`.

## Contracts

- **Step outcomes** (spec 5's `StepOutcome`, overview §3): `WS_QUEUED` (was `WS_BUSY`), `WS_DIRTY { body }` (now a
  retryable stop), `WS_SETUP_FAILED { cause, body }` (2026-11-29, WGW9: a retryable stop; cause `workspace-setup` or
  `workspace-setup-changed`), `WS_CLAIMED`.
- **`ProcessResult`** (spec 1): adds ~~`{ status: 'WAITING_WORKSPACE' }`~~ `{ status: 'WAITING_WORKSPACE'; parked?:
  true }` (2026-11-29, plan WP9); the router returns it for `wait-workspace` (and, `parked`, for row 40).
  2026-11-29, plan (WP9): **`EventProcessor.process(event, pass?)`**, with `pass = { workspaceTurn: true }` from the
  coding worker (optional, so every scripted processor compiles). The normal worker writes a hand-off as
  `WAITING_WORKSPACE`, `attempts` 0 (the coding worker's pass gets its own three), `available_at` now, no
  `processed_at`.
- **`StepContext`** and the router's state (spec 5): `workspaceTurn: boolean`, true only in the coding worker's pass
  after it took the lease (WGW3, 2026-11-27, review); the processor gets it from the loop that called it.
- **`WebhookEventStatus`** (spec 1): adds `WAITING_WORKSPACE`.
- **Coding-worker hooks** (`src/events`, registered by `WorkspaceModule`, WGW24):

  ```ts
  /** Spec 8 (WGW3, WGW19): the coding worker's two hooks; exactly one module registers them. */
  export interface CodingJobHooks {
    /** Claims the workspace lease for the event; false = held by a live job (the event stays waiting). */
    take(event: WebhookEvent): Promise<boolean>;
    /** After every pass of a taken event, whatever its result: the job's end, then the lease released. */
    finish(event: WebhookEvent, result: ProcessResult | 'FAILED'): Promise<void>;
  }
  ```

  2026-11-29, plan (WP10, WP1): the block above is replaced by four hooks; the loop claims the event (`PROCESSING`)
  before `take` (WGW3):

  ```ts
  export type CodingPassEnd =
    | { final: true; status: 'DONE' | 'IGNORED' | 'FAILED' } // the event's final status
    | { final: false }; // back in the queue: a wait, a park, a retry, an interruption

  export interface CodingJobHooks {
    /** Claims the workspace lease for the event; false = held by a live job (the event goes back unchanged). */
    take(event: WebhookEvent): Promise<boolean>;
    /** After every pass of a taken event (in `finally`): the job's end when final, then the lease released. */
    finish(event: WebhookEvent, end: CodingPassEnd): Promise<void>;
    /** On shutdown (WGW27): stops the running command; the pass then ends with an InterruptedError. */
    abort(): void;
    /** For the startup reset (WP1): the workspace lease's holder event id, or null. */
    interrupted(): Promise<string | null>;
  }
  ```

  **`InterruptedError`** (`src/contracts/interrupted-error.ts`): "this pass was interrupted, put it back" (a shutdown,
  a signal the bot didn't send, WGW9); the failure rule never counts it as final, and the coding loop puts its event
  back with the attempt taken back.

- **`WorkspaceService`** (spec 8's public surface for spec 9; names indicative, the plan fixes them):
  `prepare(job)` → `{ folder, baseCommit }`, `commit(job, message)` → the commit SHA,
  `push(job)` → the pushed SHA, `branchName(issue, run, title)`, `runCommand(job, program, args)` (WGW8's environment,
  the env values blanked, a timeout). 2026-11-29, plan (the names fixed): `prepare(job)` → a result (`ready`, `dirty`
  with its files, `setup-failed`, `setup-changed`) with the folder, the base commit and the three timings;
  `commit(folder, { branch, message })` → the commit SHA; `push(folder, { branch, baseCommit })` → the pushed SHA;
  `branchName(issue, run, title)`; `runCommand(folder, program, args)`.
- **`RepoProvider`** (overview §4): unchanged; `getPushCredentials()` gets its first callers.

## Owned tables

- **`Workspace`** (`workspace`, one row; overview §6): `id` (`'coding'`), `holder_event_id` (uuid, null when free),
  `holder_task_id`, `taken_at`, `expires_at`. Written only by `WorkspaceLeaseService`, one atomic update per claim,
  renewal and release.
- **`WorkspaceJob`** (`workspace_jobs`, new, owner 8): one row per queue entry (WGW17). Written only by
  `WorkspaceJobsStore`, each write after the session lease check like every per-issue table. 2026-11-29, plan
  (WP14): the hand-off and the preparation run inside the router's pass and assert the session lease; the job's end
  runs after the pass (the session lease released by then) and asserts the **workspace lease** (its holder ends its
  own job); the cancel hook's `dropped` rows are written in the cancel's job (session lease).

| Column | Meaning |
|---|---|
| `id` | uuid; in the queued comment's marker |
| `task_id`, `run_id`, `event_id` | the issue, the run, the `/approve` (or go-signal approval) event |
| `created_at` | when the approval reached the queue |
| `queued_at` | when it had to wait (the queued comment); null = it didn't |
| `waited_for_run_id`, `waited_for` | the run being coded then, and its `owner/repo#12 run 1` for the dashboard; null when it couldn't be named |
| `ahead` | approvals in front of it then |
| `queued_body`, `queued_post_state`, `queued_comment_id` | the queued comment (two transactions, D13) |
| `started_at` | when its job took the workspace and the issue |
| `folder`, `base_branch`, `base_commit` | `42-run-2`, `main`, the fetched commit |
| `fetch_ms`, `worktree_ms`, `setup_ms` | what each part of preparing took |
| `env_file` | the env file was copied |
| `setup_command`, `setup_exit_code`, `setup_output` | as configured; the exit code (null = none ran, or the time ran out); the last 20 lines, blanked and scanned |
| `ended_at`, `outcome`, `cause` | WGW17's outcomes; the stop's cause when there was one |
| `worktree` | `removed`, `kept`, `none` |

- **`WebhookEvent`** (spec 1): the status `WAITING_WORKSPACE`. 2026-11-29, plan (WP3, confirmed): and `parked_at`. A
  parked approval (row 40, WG12) is a `WAITING_WORKSPACE` event with `parked_at` set. The router writes it inside
  the pass, under the issue's session lease (a `/retry` between the park decision and a later write would find
  nothing to release); `/retry`'s release clears it whatever the event's status and sets `available_at` to now; the
  coding worker's put-back never touches it and claims only rows with `parked_at` null; "ahead" and "has to wait"
  (WGW14) skip parked rows. (Rejected: a far-future `available_at` as the mark: `db:events` would show "waiting until
  9999", and a query that forgets the magic date counts a parked approval as ahead.)
- One migration: the enum value, the two tables. 2026-11-29, plan (WP3): and `webhook_events.parked_at` with the
  coding worker's claim index `(status, parked_at, available_at, received_at)`.

## Usage data

- **The wait for the workspace:** `started_at - queued_at` per job (and how many were `ahead`); jobs `dropped` while
  waiting.
- **What preparing costs:** `fetch_ms`, `worktree_ms`, `setup_ms` per job, the setup results; stops by cause.
- Query to look at it:

```sh
docker compose exec -T postgres psql -U sdd_agent -d sdd_agent -c "SELECT t.external_ref, r.number AS run, j.folder, j.queued_at::time(0) AS queued, j.started_at::time(0) AS started, j.ended_at::time(0) AS ended, j.ahead, round(extract(epoch FROM j.started_at - j.queued_at)) AS wait_s, j.setup_ms, j.outcome, j.cause, j.worktree, left(j.base_commit, 7) AS base FROM workspace_jobs j JOIN tasks t ON t.id = j.task_id JOIN runs r ON r.id = j.run_id ORDER BY j.created_at DESC LIMIT 10"
```

## Configuration

Overview §5, owner 8 (changes marked):

| Variable | Default | Validation |
|---|---|---|
| `WORKSPACE_REPO_PATH` | required | absolute; a git working tree with a remote that is `TARGET_REPO` (WGW15) |
| `WORKSPACE_WORKTREES_PATH` (WGW18; was `WORKSPACE_WORKTREE_PATH`) | required | absolute; outside the clone and any git working tree; created at startup when missing |
| `WORKSPACE_SETUP_COMMAND` | empty (nothing runs) | one command, no shell operators; runs in each new worktree (WG5) |
| `WORKSPACE_LEASE_SECONDS` | `300` | integer ≥ 60; renewed every third of it |
| `WORKSPACE_ENV_FILE` (new, WG6) | empty (none) | absolute; a readable file outside the clone and the worktrees folder |
| `WORKSPACE_ENV_FILE_NAME` (new, WG6) | `.env` | a relative path; no `..`; not under `.git`; 2026-11-29, plan (WP19): letters, digits, `.`, `_`, `-`, `/` only |

In this setup: `WORKSPACE_REPO_PATH=/Users/891944/Projects/sdd-agent-sandbox`, `WORKSPACE_WORKTREES_PATH` a folder
next to it (e.g. `/Users/891944/Projects/sdd-agent-worktrees`), `WORKSPACE_SETUP_COMMAND=npm ci`,
`WORKSPACE_ENV_FILE` empty.

## Tech stack and dependencies

The `git` binary (2.32 or newer; macOS ships 2.50) through `node:child_process` `execFile`. Node's `util.parseEnv` reads
the env file (WG6). No new npm dependency.

## Commands

```text
npm run workspace:smoke   every git step once on TARGET_REPO: worktree, commit as the bot, push a smoke/ branch (WG7)
                          (-- --branch <smoke/name> to name it; never a non-smoke/ branch)
```

`npm run db:events` shows `WAITING_WORKSPACE` like any status.

## Project structure (spec 8's part of overview §1)

```text
src/workspace/
  workspace.module.ts          registers the `workspace` handler, its cancel hook and the coding worker's hooks
  git-runner.ts                execFile('git', args): WGW5's settings, WGW8's environment, a token only for fetch and push
  worktrees.service.ts         a run's folder: prune, check, create, remove (clean only), list kept ones
                               (2026-11-29, plan WP36: its own missing entry cleared, never a global prune)
  workspace-git.module.ts      2026-11-29, plan (WP21): the runner, worktrees, env file, setup command,
                               WorkspaceService, the lease, the startup checks (the smoke's module)
  workspace-lease.service.ts   the one coding-job lease: claim, heartbeat, release
  workspace.handler.ts         `claim`: the hand-off (normal worker) or the preparation (coding worker)
  workspace-jobs.store.ts      `workspace_jobs` (its only writer)
  workspace.service.ts         prepare, commit, push, runCommand (spec 9's surface)
  setup-command.ts             parse, run, time limit, output tail
  env-file.ts                  read WORKSPACE_ENV_FILE, copy it, blank its values, the bot's ignore file
  branch-name.ts               agent/<issue>-run-<n>-<slug>, the folder name
  workspace-comments.ts        the queued comment, the WS_DIRTY body, the run-ended line
  workspace-startup.ts         WGW15's checks
  smoke/                       npm run workspace:smoke
src/events/                    the coding worker's loop and `WAITING_WORKSPACE` (spec 1's files)
scripts/workspace-git-invariants.mjs
```

## Code style

```ts
// Every git command goes through the runner: an argument array, the bot's isolated settings, no shell, and a token
// only on the two commands that reach GitHub.
const credentials = await this.repos.getPushCredentials();
await this.git.run(this.clone, [
  'fetch', '--no-tags', '--no-write-fetch-head',
  credentials.remoteUrl, `+refs/heads/${base}:${BASE_REF_PREFIX}${base}`,
], { token: credentials.token });
```

## Testing strategy

- **Unit:** `decide()` rows 21–23, 37, 38 and the cancel of a waiting run; the branch name and the folder name (accents,
  emoji only, 40 characters, a hyphen cut); the setup command's parsing and refusals; the minimal environment (no
  variable of the bot's process leaks; the token never in `args`); the env values' blanking (≥ 8 characters, every
  occurrence, `[REDACTED: env NAME]`); the queued comment's forms; the `WS_DIRTY` body (20 files, "and N more"); the `WS_SETUP_FAILED` body (the last 20 lines, the fence, `~` for the home folder, env values blanked, "(no output)").
- **Integration** (test database, fake `IssueProvider`, `git` against a throwaway clone and a local bare repo that the
  fake `RepoProvider` names as the remote, no network):
  - the worktree's life: created at the fetched commit, the env file copied and ignored, removed when clean, kept with
    changes; a folder that isn't a worktree; ~~`prune`~~ the run's own entry cleared (2026-11-29, plan WP36: another
    missing worktree of the clone stays registered) after a person deleted one;
  - the developer's clone untouched: its `git status`, current branch, `origin/*`, `FETCH_HEAD`, `.git/config` and
    hooks are the same before and after a job, with uncommitted changes on a branch there;
  - git isolated: a global config with `commit.gpgsign=true`, a hook that fails and a credential helper in the test's
    `HOME` → the bot's commit succeeds unsigned as the bot, no hook ran, no helper was asked;
  - commit and push: author and committer are the bot; the branch created at the first commit; a commit holding the
    env file refused (a `.gitignore` with `!.env`); push refused for the base branch, a non-`agent/` name and a diff
    with a test secret or an env value; nothing forced;
  - the queue: two approvals → one queued comment, approval order, no overlap; a Grill answer on another issue
    processed while a job runs; cancel, restart and close while waiting; a crash (a pass's event reset to ~~`PENDING`~~
    `WAITING_WORKSPACE`, 2026-11-29, plan WP1) → its open row continues, no second comment; the session lease taken
    at the turn → back to the queue;
  - `/retry` of the `code` stop → the job again, no "nothing to approve" reply (row 37);
  - 2026-11-27, review: a GitHub error on the `executing` label → the worker's retry goes back to the claim (row 37); a
    crash during a job → the normal worker hands the event back and never prepares (WGW3) (2026-11-29, plan WP1: a
    crash between the coding worker's claim and its take; a crash during the setup command → the event straight back
    in the coding queue, its open row continued, no second row); a cancel the moment the
    coding worker takes the approval → silent, row `dropped` (row 39); a final failure while another event of the
    issue waits for its lease → the stop is still written (WGW25); a `WorkspaceError` fails at once, a network error
    is retried (WGW26); a shutdown during the setup command stops it (WGW27);
  - 2026-11-28 (WG12): a run stopped by another event's failure while its approval waits → at its turn the approval
    is parked, nothing posted; `/retry` → the failed event runs again and the approval's job follows; a restart drops
    it;
  - the working sign around the job; spec 13's sweep with a `WAITING_WORKSPACE` event.
- **Existing suites** that assert the `workspace` stop (`step-not-built` at `workspace`: specs 5, 7, 13, 14) move to
  the `code` stop, with a throwaway clone in the test setup; the plan lists them. 2026-11-29, plan: listed under its
  "Existing tests and code this plan changes" (16 assertions in 4 suites: `bot-feedback`, `documents-replies`,
  `up-to-date-approvals`, `documents-plan`), each through a helper that runs the normal drain, the coding drain and
  the normal drain again; also the literals the compiler checks (`RouterState`, `storedEvent()`), `decide()`'s rows
  21 and 22, the gate's `executing` case, the worker suites (unchanged), the sweep and the invariant scripts of specs
  7 and 13. The git fixture (a bare remote, a clone, the worktrees folder under the system's temp folder) is reset per
  test.
- **Smoke** (manual, WG7) and the **invariants script** (WGW23).

## Setup & configuration → `docs/guides/setup-github-agent-local.md`

A new section: the workspace.
- Choose the worktrees folder (outside the sandbox clone and this repo); set the four `WORKSPACE_*` variables; `npm
  run db:migrate`.
- The env file, only when the target repo's tests need variables: create it by hand with test values only, set
  `WORKSPACE_ENV_FILE` (and `WORKSPACE_ENV_FILE_NAME` when the code reads another name).
- What the bot keeps and removes (WG4's table), how to remove a kept folder, that the bot never deletes branches.
- `npm run workspace:smoke`, and deleting its branch afterwards.
- `.env.example` gets the new variables.

## Changes to earlier specs' behavior

- **Spec 1 (`walking-skeleton`):** the status `WAITING_WORKSPACE` and the worker result for it; a second loop in the
  worker for `WAITING_WORKSPACE` events with the hooks `WorkspaceModule` registers; both loops start after the
  recovery hook (spec 13); the failure rule (permanent, or the last attempt) becomes one exported function the router
  uses too (WGW25); a shutdown stops the coding worker's command instead of waiting for it (WGW27). 2026-11-29, plan
  (WP1, WP9, WP10): the failure rule moves to `src/events/failure-rule.ts` unchanged, plus an `InterruptedError` is
  never final; `EventProcessor.process(event, pass?)`; the startup reset puts the workspace lease's holder back as
  `WAITING_WORKSPACE` while it is `PROCESSING`; a shutdown puts the coding pass's event back the same way.
- **Spec 2 (`intake-authorization`):** 2026-11-29, plan (WP2, confirmed): `IntakeService.reread(event)` for the coding
  worker's pass: the event's input from its stored payload with intake's payload rules and no `getAccessLevel` call;
  an event it wouldn't accept ends `IGNORED` with intake's reason. Intake itself is unchanged.
- **Spec 3 (`github-providers`):** no code change; `getPushCredentials()` gets its callers (fetch, push), as G8
  planned; G14 ("the bot has no git code until spec 8") is over.
- **Spec 5 (`router-session-lease`):** RL7 amended (WG1); `decide()`: row 21 (`WS_QUEUED` → `wait-workspace`), row 22
  (retryable), new rows 37–41, `workspaceTurn` in its state (WGW3); `RunService.acceptRetry` also releases the
  issue's parked approvals (WG12); `WORK_RESULT_STOPS.WS_DIRTY` retryable and `WS_SETUP_FAILED` added (its two causes, retryable; WGW9);
  `stopCauseOf()` maps `WorkspaceError` (WGW26); the router's `wait-workspace` action (today it throws "row 21 (WS_BUSY)
  needs spec 8"); a final failure's stop written inside the job (WGW25; spec 5's plan P10 and the failure hook's role
  narrowed); a run's end drops its waiting approvals (WGW12); "Agreed for later specs" → spec 8 answered (`WS_DIRTY`
  retryable: yes, WG3; the branch uses `Run.number`: yes, WG9).
- **Spec 7 (`spec-plan-approvals`):** ~~no code change~~ (2026-11-29, plan WP8: one condition). "Agreed for later
  specs" → spec 8: the `/retry` of a run stopped at `workspace` continues there (now through the queue); its deferred
  code search goes to spec 15.
  - 2026-11-29, plan (WP8): row 37 needs spec 7's gate in `executing`: the router asks it there too, and the gate
    answers as in `ready-for-dev` with nothing waiting (`done` when this event made the run's last approval, else
    `already-approved`, also when no document is approved: no throw), one condition in its verdict. In `executing` the
    router keeps only `done` and passes every other verdict on as none, so row 36's reply ("has nothing to approve:
    run N is writing the code") stays word for word; `WorkflowModule` never reads `task_documents` itself.
  - 2026-11-29, plan (WP27): its invariant 8 also checks runs with a job row that started or a stop at `code`.
- **Spec 11 (`skill-discovery`):** SD13's git-backed reader → spec 15 (WG11).
- **Spec 12 (`bot-data-protection`):** no change; BDW10 holds (no protected-path check at commit); the push's diff scan
  is D15's, now in code (WGW7); `BOT_CONFIG_PATHS` unchanged (spec 8 reads no configuration from the target repo).
- **Spec 13 (`bot-feedback`):** BF2 extended (WG8); the sweep counts `WAITING_WORKSPACE` as unfinished (WGW21); its
  "Agreed for later specs" → spec 8 answered (`ready-for-dev` while waiting; the queued comment is its own answer).
  2026-11-29, plan (WP27): its invariant 3 also accepts a 🚀 on an `/approve` whose event has a `workspace_jobs` row
  with `started_at` inside its working window (WG8: the sign without a model call); (WP7) a cancel takes down the
  sign of an approval it dropped (the pending removal, run again after the run's end).
- **Spec 14 (`up-to-date-approvals`):** none; UAW8 holds.
- Each gets a dated note pointing here when this spec is approved.

## Changes to the overview (made with this spec, applied when it is approved)

- **D11:** annotated (2026-11-27, spec 8): every last approval goes through the queue to a coding worker next to the
  normal one, one coding job at a time; the queued comment only when the approval waits, naming the issue being coded
  (WG1, WG2, WGW1).
- **D12:** annotated: "the worktree is left as is" = the run's own folder is kept (WG4).
- **D35 (new, 2026-11-27, WG11):** a new spec 15 `local-repo-reads`, built after spec 10, with WG11's starting list.
- **F5, F6:** resolved by spec 8 (WG5, WG9).
- **§1:** row 8's responsibility in final words, depends on 1, 3, 4 (the scanner), 5; a row 15; the build order gains
  15 after 10.
- **§2:** the bot's worktrees: one per run under `WORKSPACE_WORKTREES_PATH`, created and removed by the bot (WG4).
- **§3:** the step outcomes (`WS_QUEUED`); rows 21–23 as below; rows 37–41; rows 6 and 7 drop a waiting approval;
  row 30's `/retry` also releases the issue's parked approvals (WG12);
  rows 30, 31, R5 and D25: rows 22, 38 and 41 are retryable too; the diagram's `readyForDev --> executing` label ("the
  worktree is ready").

  | # | State | Input | Action | Next |
  |---|---|---|---|---|
  | 21 | ↳ workspace claim | `WS_QUEUED` | The event waits for the coding worker (`WAITING_WORKSPACE`); one queued comment when it has to wait (WG2). Its turn goes through the whole pipeline again (D11) | unchanged |
  | 22 | ↳ workspace claim | `WS_DIRTY` | The comment with the files; the job ends, the folder kept | needs-human (retryable, WG3) |
  | 23 | ↳ workspace claim | `WS_CLAIMED` | Start the Coder job (heartbeat on); until spec 9 the `code` step isn't built (WGW11) | executing |
  | 37 | executing | the `/approve` that made the run's last approval, re-run for any reason (a worker retry, a crash, `/retry`) | `ready-for-dev`, then the workspace claim again (WGW11; spec 9 replaces it) | rows 21–23 |
  | 38 | any with a running run, the issue closed | an approval's turn in the coding worker (`workspaceTurn`) | A retryable stop `issue-closed`: reopen, then `/retry` (WGW13) | needs-human |
  | 39 | no current run (cancelled while it waited) | an approval's turn in the coding worker | Ignored, silently (`run-ended`); its row `dropped` (WGW12). A newer run: stale (R1) | draft |
  | 40 | needs-human (the run stopped while its approval waited) | an approval's turn in the coding worker | Back to the queue, parked, silently; row 30's `/retry` releases it (WG12) | needs-human |
  | 41 | ↳ workspace claim | `WS_SETUP_FAILED` (the setup command failed, ran out of time, or changed files) | One comment with its last lines or the changed files (WGW9); the job ends, the folder removed when clean | needs-human (retryable) |

  Rows 22, 38 and 41 are retryable stops; rows 30, 31, R5 and D25 are amended to say so (only row 28's failures were
  retryable).

- **§5:** the table under "Configuration".
- **§6:** `Workspace` (its columns), `WorkspaceJob` (new, owner 8), `WebhookEvent` "extended by 8" (already listed).
- **§7:** rule 6 (two workers: one normal event and one coding job at a time); rule 12 ("only inside the bot's own
  worktrees"); rule 13 ("no push to the base branch" now enforced in the push function).
- **Edge case 8:** resolved (WGW4, WG9, WG4, WGW3).
- **Verification rows (8):** "`/approve` two issues back to back → the second gets one queued comment naming the
  first, and starts by itself after it"; "uncommitted changes on branch X in `WORKSPACE_REPO_PATH` → a coding job →
  the same status output, branch and `origin/*` before and after".

## Changes to the idea doc

§10 "Execution environment (MVP)", the git part of "Coder" and "Identity" get "→ moved to
`docs/specs/spec-github-agent-workspace-git.md`", with what changed: one worktree per run instead of one reused
(WG4); the env file instead of a one-time manual copy (WG6); the coding worker (WG1); the hidden ref and the isolated
git (WGW4, WGW5). §11 "Future": "Scalable execution" notes that a worktree per job exists now (its "intermediate
step"); parallel jobs stay there.

## Edge cases

- **The developer works on any branch of their clone, with uncommitted changes:** nothing changes for them; the
  bot's fetch goes to the hidden ref; worktree metadata goes to `.git/worktrees/` (git's own, shared).
- **The developer runs `git fetch` or `git gc` in their clone during a job:** git's locks handle it; `gc` keeps what
  the worktrees and the hidden ref point to.
- **The developer deletes a kept folder by hand (`rm -rf`):** ~~the next job runs `git worktree prune`.~~ 2026-11-29,
  plan (WP36): the run's next job clears that folder's entry only (`git worktree remove <folder>`); the developer's own
  missing worktrees stay registered.
- **Two approvals on the same issue:** impossible (one run, every approval once); a retried one continues its row.
- **The issue's title changes after the worktree exists:** the branch takes the title at its first commit (WG9).
- **A title with only emoji or symbols:** `agent/42-run-2`.
- **`TARGET_BASE_BRANCH` renamed on GitHub:** the fetch fails → a retryable stop naming it.
- **The sandbox's `main` moved between the approval and the turn:** the worktree starts from `main` at the turn;
  changes after the approval are spec 9's to handle (spec 14).
- **Disk full during the setup command:** it fails → WGW9's stop.
- **The Mac sleeps during a job:** the leases expire; at wake-up the pass continues and renews them if no one took
  them; another instance could have (only with two instances).
- **Branch protection requiring signed commits:** the push is refused by GitHub → spec 9's stop with GitHub's message;
  commits through the API (signed for the App) are Future (idea doc §10 "Known risk").
- **A target repo whose `.gitignore` un-ignores the env file's name:** the commit is refused (WG6).
- **Two app instances on one database:** ~~the workspace lease keeps one coding job at a time; the second instance's
  queued comment says "busy with another coding job" (WGW14).~~ 2026-11-29, plan (WP33, confirmed): **not
  supported.** The second instance's startup reset takes the first one's live events (spec 5's reset already turns
  every `PROCESSING` row back, the first instance's normal ones too), and with the lease's "held by the same event"
  rule both could code one run. WGW14's "busy with another coding job" form stays for a holder that can't be named.
  (Rejected: a token per pass on the lease and a reset that waits for an expired lease: two instances would then never
  code one run twice, but spec 5's reset would still break their normal events.)

## Boundaries

- **Always:** run git and commands only through the workspace's runner (argument arrays, isolated settings, minimal
  environment); a fresh token per network command; keep a folder with uncommitted changes; release the workspace when
  a pass ends; answer every waiting approval (queued comment, then the sign).
- **Ask first:** deleting anything (branches, a folder with changes, files in the clone); a new App permission; a
  command the developer didn't configure; any change to the developer's git settings.
- **Never:** touch the developer's working tree, index, `HEAD`, branches, `origin/*` or settings; force-push; push the
  base branch; write a token anywhere (`.git/config`, the database, the log, a comment); give the model git; copy a
  file from the developer's clone on its own; pass the bot's environment to a command; delete a branch; remove a
  folder with uncommitted changes; post a local path.

## Verification matrix

**Setup to observe:** the issue's timeline and sidebar; `npm run db:events` (`WAITING_WORKSPACE`); the jobs query
under "Usage data"; and, in a separate terminal:

```sh
( set -e
  git -C /Users/891944/Projects/sdd-agent-sandbox status --short
  git -C /Users/891944/Projects/sdd-agent-sandbox branch --show-current
  git -C /Users/891944/Projects/sdd-agent-sandbox rev-parse origin/main
  git -C /Users/891944/Projects/sdd-agent-sandbox worktree list
  git -C /Users/891944/Projects/sdd-agent-sandbox config --show-origin --get-regexp 'http\..*extraheader' || echo "no extraheader"
)
```

Issues `#A`…`#H` are throwaway sandbox issues named in the plan's checkpoints. "Within seconds": at most ~10 s after
the event's `received_at` when nothing else is queued. Rows marked (slow) run my instance with
`WORKSPACE_SETUP_COMMAND=sleep 60`, so a job holds the workspace for a minute.

2026-11-29, plan: the plan's checkpoints run the rows in their own order. The setup-command and env-file rows run on
`#A` by `/retry` (one issue, no model call). The queue rows use `sleep 180` (60 s leaves no room for one model call
and two replies inside one wait); the first two run as one sequence of three approvals (`#D` shows the first form,
`#E` "1 more approval is ahead"); the replies row runs before the Grill row (the normal worker answers one event at a
time, and `#F`'s model call would hold the replies behind it); the cancel and `kill -9` rows get an approval waiting
with `/retry`s of stopped runs. The env file's commit row ticks with its test (Checkpoint 2).

**Startup** (2026-11-29, Checkpoint 2: Claude's instance on port 3101 with the test database and Hugo's `.env`, one
start per value)
- [x] `WORKSPACE_REPO_PATH` → a folder that isn't a git repo → the app doesn't start; one line names
  `WORKSPACE_REPO_PATH`. ("… isn't a git working tree: it has no .git folder", exit code 1.)
- [x] `WORKSPACE_REPO_PATH` → this bot repo → the app doesn't start: no remote of it is `Hugoer/sdd-agent-sandbox`.
  ("…: none of its remotes is TARGET_REPO (Hugoer/sdd-agent-sandbox); is it the clone of the right repo?")
- [x] `WORKSPACE_WORKTREES_PATH` inside the sandbox clone, or inside this repo → the app doesn't start, naming it.
  ("… is inside the clone (WORKSPACE_REPO_PATH) …", "… is inside the git working tree /Users/891944/Projects/sdd-agent
  …"; neither folder was created.)
- [x] `WORKSPACE_WORKTREES_PATH` → a folder that doesn't exist → created; the startup line names it, "kept: none".
  (`…/sdd-agent-worktrees-s4`, created with the bot's ignore file; removed after the row.)
- [x] `WORKSPACE_SETUP_COMMAND="npm ci && echo hi"` → the app doesn't start ("no shell operators"). (The schema's
  "Invalid environment configuration: - WORKSPACE_SETUP_COMMAND: must be one command … with no shell operator …".)
- [x] `WORKSPACE_ENV_FILE` → a missing file, or `WORKSPACE_ENV_FILE_NAME=../x` → the app doesn't start, naming it.
  ("WORKSPACE_ENV_FILE (…) isn't a readable file"; the schema refuses `../x` naming `WORKSPACE_ENV_FILE_NAME`.)
- [x] Copy the sandbox clone's `.git/config` aside; add `url.git@github.com:.insteadOf https://github.com/` to it → the
  app doesn't start, naming the setting. Put the copy back (2026-11-27, review: `git config --unset` leaves an empty
  section, which the byte check under "Invariants" would flag). (2026-11-29, run by Claude with Hugo's OK: "… has the
  git setting `url.git@github.com:.insteadof`, which would reroute the bot's fetch or push (WG13) …", exit code 1;
  the copy put back, `shasum` `47678b91…` before and after.)

**The smoke (WG7)**
- [x] `npm run workspace:smoke` → PASS lines; on GitHub the branch `smoke/workspace-<time>` has one commit whose
  author is the App (`<app>[bot]`, its avatar); no `extraheader` in the clone; the clone's status, branch and
  `origin/main` are the same before and after; the smoke's folder is gone; `git config --global user.name` unchanged.
  The branch is deleted afterwards (by you, or me with your OK). (2026-11-29, Checkpoint 2: every line `PASS`;
  `smoke/workspace-20261129-180817` has one commit, `dea323e` on `main`'s `cee239d`, author and committer
  `sdd-agent-app[bot] <354930466+sdd-agent-app[bot]@users.noreply.github.com>`, GitHub user type Bot with the App's
  avatar, unsigned, one file `.sdd-agent-smoke/20261129-180817.md`; the clone clean on `main`, `origin/main` and the
  `.git/config` checksum the same, `user.name` still `hugo`. The branch's deletion waits for T20.)
- [x] `npm run workspace:smoke -- --branch main` → refused before git runs; `git ls-remote` shows `main` unchanged.
  (2026-11-29: "FAIL branch: main isn't a smoke/ branch …", exit code 1, before the app context starts; `feature/x`
  the same; GitHub's `main` still `cee239d`.)

**A coding job, until spec 9 (WG4, WG5, WG8, WGW11)**
- [x] With uncommitted changes on a branch `wip` in your clone: `#A` (`code-only`) `/approve` on "Ready to code" →
  within seconds 🚀 on the `/approve` and `bot: working`; the folder `A-run-1` appears and `npm ci` runs there;
  `status: executing`; then "⚠️ Run 1 stopped at step `code`: this version of the bot has no `code` step yet.
  (`step-not-built`)"; `bot: working` off; `A-run-1` gone; NO `agent/` branch in `git branch`; NO queued comment;
  your clone: the same `git status --short`, still on `wip`, the same `origin/main`. The job row: `started_at` set,
  `queued_at` empty, `base_commit` = `main`'s head, `setup_ms` > 0, outcome `ready`, worktree `removed`.
  (2026-12-01, Checkpoint 4: `#A` = sandbox #101. 🚀 and `bot: working` 5 s after the `/approve`; `101-run-1` existed
  13:13:34–13:14:24 and `npm ci` ran there (exit 0, 41.8 s); `status: executing`; the `code` stop word for word; `bot:
  working` off; no `agent/` branch locally or on GitHub; no queued comment; the clone still on `wip` with ` M
  README.md`, `origin/main` `cee239d`. The row: `started_at` set, `queued_at` empty, `base_commit` `cee239d` =
  GitHub's `main`, `setup_ms` 41796, `ready`, `removed`.)
- [x] `/retry` on `#A` → 🚀 on the `/retry`; a new job row; the same `code` stop as a new comment; NO "has nothing to
  approve" reply; the run isn't left in `executing`.
  (2026-12-01, Checkpoint 4: on #101: 🚀 on the `/retry`; the labels `executing`, then `ready-for-dev` (row 37),
  `executing`, `needs-human`; a second row `ready`/`removed`; two `code` stops; no "has nothing to approve".)
- [x] `#B` (`spec-code`) `/approve` the Spec → `ready-for-dev`, then the same path; the folder's files are `main`'s at
  the job's start (`git -C <folder> rev-parse HEAD` = the row's `base_commit`, logged during the job).
  (2026-12-01, Checkpoint 4: `#B` = #102 with `grill: skip`: Spec v1 in one model call; `/approve` → `ready-for-dev`,
  the job; while `npm ci` ran, `git -C 102-run-1 rev-parse HEAD` = `cee239d37fad…` = the log's "fetched main at
  cee239d" = the row's `base_commit`; then the `code` stop.)
- [x] An issue whose run stopped at `workspace` before spec 8 (one of sandbox #90–#100): `/retry` → the job runs,
  then the `code` stop.
  (2026-12-01, Checkpoint 4: sandbox #90, stopped at `workspace` on 2026-11-26 23:39: `/retry` → `ready-for-dev`, the
  Plan's `/approve` re-run and handed off, the job (`npm ci` 3.6 s), the `code` stop; the row `ready`/`removed`.)

**The queue (WG1, WG2, WGW1–WGW3, WGW12–WGW14)** — `#C`, `#D`, `#E` are `code-only` issues (no model call: "Ready to
code", then `/approve`); `#F` is a `full-sdd` issue at Grill Me (2026-11-27, review: the replies depend on the lane).
- [x] (slow) `/approve` `#C`, then `#D` within 10 s → `#D` gets one comment "⏳ [Your `/approve`](…) counts. The bot
  codes one issue at a time and is coding #C now. This issue's code starts right after it, so there's nothing to
  do."; `#C`'s timeline shows the bot mentioned it in `#D`; `#D` keeps `ready-for-dev` with NO 🚀 until `#C`'s job
  ends, then 🚀 and `bot: working` within seconds; the log has `#D run 1: queued behind #C run 1 (0 ahead)` and `#D
  run 1: took the workspace after …`; `#D`'s row: `queued_at`, `waited_for` = `#C` run 1, `ahead` 0, `started_at`
  after `#C`'s `ended_at`.
  (2026-12-01, Checkpoint 5: `#F` = sandbox #105; `gh issue comment` failed twice with a GitHub GraphQL error, so
  `#E`'s `/approve` went first: the roles became `#C` = #108 (the running job), `#D` = #106, `#E` = #107, comments
  posted over REST. `#D` got the comment word for word naming #108; #108's timeline shows the mention from #106 and
  #107; `#D` kept `ready-for-dev` with no 🚀 until #108's job ended at 16:23:16, then 🚀 at 16:23:17 and `bot: working`;
  the log: "#106 run 1: queued behind #108 run 1 (0 ahead)", "#106 run 1: took the workspace after 2 min 44 s"; the
  row: `queued_at` set, `waited_for` `Hugoer/sdd-agent-sandbox#108 run 1`, `ahead` 0, `started_at` after #108's
  `ended_at`.)
- [x] (slow) Three approvals `#C`, `#D`, `#E` → `#E`'s comment says "1 more approval is ahead of this one"; the jobs
  start in that order, never two at once.
  (2026-12-01, Checkpoint 5: #107's comment: "is coding #108 now; 1 more approval is ahead of this one"; the jobs:
  #108 16:20:08–16:23:17, #106 16:23:19–16:26:27, then #107 (its `issue-closed` stop at its turn, its `/retry` job
  16:26:52–16:30:00): in received order, never two at once.)
- [x] (slow) While `#D` waits, answer a Grill question on `#F` → its next question is posted before `#C`'s job ends.
  (2026-12-01, Checkpoint 5: answered at 16:20:51 while #108's job ran: the Grill's evaluation (2 model turns) posted
  round 2 at 16:21:59; #108's job ended at 16:23:16.)
- [x] (slow) While `#D` waits: `/approve` again → one "already approved" reply; `/refresh` → "has nothing to refresh: a
  `code-only` run has no Spec or Plan …" (in `full-sdd` or `spec-code` it would be "comes too late: every approval of
  run 1 is in …", covered by spec 13's tests); NO second queued comment.
  (2026-12-01, Checkpoint 5: on #106: "already approved" (GitHub delivered that `/approve`'s webhook 12 s late, after
  the `/refresh`, so its reply came after the Grill's model call); `/refresh` → the `code-only` reply; one queued
  comment.)
- [x] (slow) While `#D` waits, remove its `workflow:` label → the run-ended comment with "Its approval was waiting for
  the workspace and no longer counts."; `#D`'s event `IGNORED` (`run-ended`) at once; its row `dropped`; when `#C`
  ends, `#D` never starts.
  (2026-12-01, Checkpoint 5: #106 waiting after its `/retry` (the `/retry` form: "⏳ Run 1 continues after the bot's
  current coding job (#108). …", no link): the run-ended comment with the line; its event `IGNORED` (`run-ended`), its
  `processed_at` = the run's `ended_at` (one transaction); its row `dropped`/`none`; #108's job ended at 16:33:37 and
  #106 never started.)
- [x] (slow) While `#E` waits, close `#E` → at its turn: "⚠️ Run 1 stopped at step `workspace`: this issue was closed
  while its approval waited for the workspace. Reopen it first. (`issue-closed`)"; reopen, `/retry` → its job runs.
  (2026-12-01, Checkpoint 5: #107 closed at 16:23:45 while #106's job ran: at its turn (16:26:27) the stop word for
  word, its row `closed`/`issue-closed`; reopened, `/retry` → its job, the `code` stop.)
- [x] (slow) `kill -9` the app while `#E` waits → start it again → `#E` still `WAITING_WORKSPACE`, starts when the
  workspace is free; NO second queued comment. (2026-11-29, plan WP1: the approval whose job ran at the kill comes
  back to the queue and starts first.)
  (2026-12-01, Checkpoint 5: #108's job running (after its `/retry`) and #107 waiting with its queued comment: `kill
  -9` at 16:34:24; at the start: `kept: 108-run-1`, #108's approval back in the coding queue and taken first ("took
  the workspace again", its `sleep 180` from the killed app stopped first, WP34), its row continued; #107 waited, then
  "took the workspace after 3 min 46 s"; still two queued comments on #107, one per queue entry.)

**Leftovers (WG3, WGW10)**
- [x] (slow) `kill -9` the app during `#G`'s job; put a file `scratch.txt` in the folder `G-run-1`; start the app →
  the WG3 comment on `#G` naming `G-run-1` and "New: `scratch.txt`"; the folder kept; the row `dirty`, worktree
  `kept`; the startup line lists `G-run-1` as kept.
  (2026-12-01, Checkpoint 4: `#G` = #103 with `sleep 60`: `kill -9` of the app at 13:33:12 while `sleep 60` (pid
  70380) ran; `scratch.txt` put in `103-run-1`; at the start: `kept: 103-run-1` in the startup line, the approval back
  in the coding queue (WP1), `bot: working` left for its event by the sweep (WGW21), the pass took the workspace
  "again" (the same row) and first stopped the `sleep 60` still running ("left running by an earlier app: stopping its
  process group", WP34); the WG3 comment naming `103-run-1` and "New: `scratch.txt`"; the folder kept; one row
  `dirty`/`kept`.)
- [x] `/retry` on `#G` without cleaning → the same stop as a new comment; delete `scratch.txt`, `/retry` → the folder
  is created again from `main` and the job runs (the `code` stop).
  (2026-12-01, Checkpoint 4: on #103: a second WG3 comment; with `scratch.txt` deleted, `/retry` → `103-run-1` removed
  and made again from a fresh fetch of `cee239d`, the `code` stop; the rows `dirty`/`kept`, `dirty`/`kept`,
  `ready`/`removed`.)
- [x] While `G-run-1` is kept, `#H`'s job runs in `H-run-1` (another issue isn't blocked).
  (2026-12-01, Checkpoint 4: `#H` = #104: its job ran in `104-run-1` with `103-run-1` kept, the `code` stop, its
  folder removed.)

**The setup command (WGW8, WGW9)**
- [x] `WORKSPACE_SETUP_COMMAND=false` → "⚠️ Run 1 stopped before coding: the setup command `false` failed (exit code 1)
  in the bot's worktree `…-run-1`. Its last lines: (no output)", `/retry` and the restart line (`workspace-setup`); the
  folder removed. Back to `npm ci`, restart, `/retry` → the job runs.
  (2026-12-01, Checkpoint 4: on #101: the comment word for word, the `/retry` and restart bullets once each,
  `workspace-setup`, `101-run-1` removed; back to `npm ci`, restart, `/retry` → the `code` stop.)
- [x] `WORKSPACE_SETUP_COMMAND=npm ci --registry https://registry.invalid` → the stop shows npm's last lines in a code
  block; your home folder appears as `~`, never `/Users/891944`; nothing in the block is a link or a mention.
  (2026-12-01, Checkpoint 4: with a warm npm cache that command installs from the cache, never asks the registry, and
  the job reaches the `code` stop; with `--prefer-online` added (npm must ask the registry) it failed after ~70 s:
  npm's last lines (`ENOTFOUND registry.invalid`, …) in a ```text block, `~/.npm/_logs/…` for its log; GitHub's
  rendering of the comment: one code block, no link, no mention, no `/Users/891944`; the row keeps the full paths.)
- [x] `WORKSPACE_SETUP_COMMAND=npm version patch --no-git-tag-version` → a stop `workspace-setup-changed` naming
  `package.json` and `package-lock.json`; the folder kept (remove it by hand after the row).
  (2026-12-01, Checkpoint 4: `package-lock.json`, `package.json` named; `101-run-1` kept with both changed; the row
  `failed`/`workspace-setup-changed`/`kept`; the log "kept (setup changed files)"; removed by hand with `git worktree
  remove --force` (Hugo's OK).)
- [x] `WORKSPACE_SETUP_COMMAND=printenv GOOGLE_API_KEY` → the stop "failed (exit code 1)" with "(no output)": the
  bot's key isn't in the command's environment.
  (2026-12-01, Checkpoint 4: on #101: "the setup command `printenv GOOGLE_API_KEY` failed (exit code 1) … Its last
  lines: (no output)".)

**The env file (WG6)**
- [x] `WORKSPACE_ENV_FILE` → a file with `SANDBOX_TEST_SECRET=spec8-check-0001`, `WORKSPACE_SETUP_COMMAND=cat .env
  missing-file` → the stop "failed (exit code 1)"; its comment, the row's output and the log show
  `SANDBOX_TEST_SECRET=[REDACTED: env SANDBOX_TEST_SECRET]`; `spec8-check-0001` appears nowhere (the issue, the log, a
  dump of `workspace_jobs` and `webhook_events`).
  (2026-12-01, Checkpoint 4: `~/.config/sdd-agent/spec8-matrix.env` (removed after the checkpoint): the comment, the
  row and the log show the blanked line; `spec8-check-0001` in no comment of #101, no instance log of the checkpoint,
  and no row of any table.)
- [x] (slow) The same env file, `WORKSPACE_SETUP_COMMAND=sleep 60`: during the minute, a plain `git status` in the
  folder shows `?? .env` (the sandbox doesn't ignore it); the job still counts the folder as clean, reaches the
  `code` stop and removes the folder, the copy with it (2026-11-27, review: the failing command left no moment to
  look).
  (2026-12-01, Checkpoint 4: at 13:29:44 a plain `git status --short` in `101-run-1` showed `?? .env` (with Hugo's git
  settings and with none), the copy `0600`; the job: "ready (setup 1 min 0 s)", the `code` stop, the folder and the
  copy removed; the row `env_file` true, `ready`/`removed`.)
- [x] `npm run test:integration` → the test "a commit holding the env file is refused" (a `.gitignore` with `!.env`)
  passes. (2026-11-29, Checkpoint 2: `test/workspace-commit.integration.spec.ts`, "refuses a commit that would hold the
  env file (a .gitignore with !.env): nothing committed (matrix E3)"; also with no env file configured, WP20.)

**Invariants**
- [ ] `node scripts/workspace-git-invariants.mjs <issues>` → every check PASS; with one row's `ended_at` edited to
  overlap another job → FAIL.
- [ ] `grep -c ghs_` over the app log and a dump of the database → 0: no token stored or logged.
- [ ] No issue keeps `bot: working` after its job; every approval that waited got exactly one queued comment.
- [x] Your clone's `.git/config` and `.git/hooks` are byte-identical (`shasum`) before and after the job rows (the
  `insteadOf` row puts its copy back).
  (2026-12-01, Checkpoint 4: on `wip` with ` M README.md` from before #101's first job to after #104's: the branch,
  the status, `origin/main`, the worktree list, `.git/config` and the 14 hooks identical; Checkpoint 5's job rows
  complete it.)
  (2026-12-01, Checkpoint 5: on `main`, clean, before and after the queue's job rows: the same `.git/config` checksum
  `47678b91…` and the same 14 hooks.)

## Success criteria

- Every verification row passes on the sandbox; `npm run typecheck && npm run lint && npm test && npm run
  test:integration` pass; the smoke passes.
- While a coding job runs, other issues get their answers; no two coding jobs ever overlap; no approval waits without
  a visible answer; the developer's clone, identity and settings never change.
- The overview, the earlier specs' notes, the idea doc, the setup guide, `.env.example`, `AGENTS.md` (State) and the
  README reflect this spec.

## Out of scope (deferred)

- **Parallel coding jobs** and containers (idea doc §11 "Scalable execution"). 2026-11-28 (WG13): the developer's
  goal is to run the bot in Docker, where its commands see only the container.
- **Local repo reads and code search** → spec 15 (WG11).
- **Secrets from the code host's store** (not readable through the API, WG6) and a `.env.example` comparison.
- **Copying other untracked files** into the worktrees (only the env file).
- **Deleting branches or kept folders automatically.**
- **Commits through GitHub's API** (signed for the App) for repos that require signed commits.
- **A setting for the setup command's time limit** (15 minutes, a constant, until the usage data says otherwise).

## Agreed for later specs

- **Spec 9 (`coder`):**
  - calls `prepare` through the `workspace` step as here, then `commit` (which creates the branch, WG9) and `push`;
    the job's end removes or keeps the folder (WGW19); green and red both leave nothing uncommitted;
  - its file tools work only inside the run's folder and refuse the env file by `WORKSPACE_ENV_FILE_NAME` and every
    `.env` file (spec 12's list); its commands use `runCommand` (WGW8's environment, the env values blanked);
  - its own retry and interrupted rules in `executing` replace row 37 (WGW11);
  - its red-run comment names the branch and says the folder is gone, so `git switch <branch>` works in the clone;
  - a push refused (WGW7 or GitHub) becomes its stop;
  - extends `workspace_jobs` with the Coder's part;
  - the code the Coder writes runs with the developer's account: anything that account can read could reach an
    output; spec 9 decides how far to limit it (output scanning; a container is Future).
  - 2026-11-28 (WG13): its interview decides how much of the developer's account the Coder's commands may use (their
    `~/.npmrc`, git settings and SSH agent, as the setup command does), knowing that model-written code runs there
    and that the goal is Docker.
- **Spec 10 (`quality-gate`):** reads the PR head through GitHub (or spec 15), never a worktree.
- **Spec 15 (`local-repo-reads`, D35):** WG11's starting list; it reuses the git runner and the fetch.
- **Dashboard (no spec yet):** reads `workspace_jobs`.

## Open questions

None blocks this spec. The fresh-context review (2026-11-27) and its interview (WG12, WG13, 2026-11-28) are done; the
write-time interview (2026-11-29) changed WGW9 and confirmed WGW13. The other WGW decisions follow from rules already
settled and are reviewed with this spec.
