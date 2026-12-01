# Implementation Plan — Spec #8: Workspace & Git

> **Created:** 2026-11-29 · **Status:** draft 2026-11-29; fresh-context review 2026-11-29, its fixes with no choice
> applied (see "Review"); WP1, WP2, WP32 (GitHub-visible, Questions 1–3) and WP3, WP33 (write-time, decisions 1–2)
> confirmed one at a time the same day, all as recommended; approved 2026-11-29 (`eeacc8a`).
>
> **Why this file exists:** turns the approved spec `docs/specs/spec-github-agent-workspace-git.md` (spec 8,
> `workspace-git`, approved 2026-11-29 in `bca7427`) into ordered, verifiable tasks (skill
> `agent-skills:planning-and-task-breakdown`). The spec stays normative: this plan adds order, slicing and build-time
> decisions only. The task checklist lives here (repo placement rules override the skill's `tasks/todo.md`). It is the
> one plan for everything the spec changes, also the code that specs 1 (`walking-skeleton`, `src/events`), 2
> (`intake-authorization`, `src/intake`: one method, WP2), 5 (`router-session-lease`, `src/workflow`), 7
> (`spec-plan-approvals`, `src/documents`: one condition of the gate, WP8) and 13 (`bot-feedback`: the startup sweep,
> its invariant script) built, and spec 7's invariant script.
>
> **Also read:** overview §3 rows 18–23, 28, 30, 36–41, R4, R5 and the diagram; §5 (`WORKSPACE_*`); §6 (`Workspace`,
> `WorkspaceJob`, `WebhookEvent`); §7 rules 6, 12–14 (already updated for spec 8 on 2026-11-29).
>
> **Build effort:** max (overview §1, row 8).

## Overview

After the last `/approve` of a run, the bot prepares a clean place to code, as itself, and keeps answering every other
issue meanwhile. On GitHub: the approval is handed to a **coding worker** next to the normal one; when another issue
is being coded, the approval gets **one queued comment** naming it; at its turn the `/approve` gets 🚀 and the issue
`bot: working`, the bot fetches `main` with a fresh App token, creates the run's **worktree** (`42-run-2`, outside your
clone), copies the env file when one is configured and runs the setup command (`npm ci`); then `status: executing`
and, until spec 9, the stop at `code` (`step-not-built`); the folder is removed when nothing is left uncommitted, kept
otherwise. Leftovers, a failing setup command, a closed issue each stop the run with a retryable comment. Commit and
push are built and proven with `npm run workspace:smoke`. Plain code: no model call is added or removed.

Built in 21 tasks (T0–T20), 6 checkpoints:

0. **Before any code** (T0–T1): the GitHub half of the git probe; this plan's fixes in the spec.
1. **Settings, tables, the git runner** (T2–T4). Nothing changes on GitHub. **`npm run dev` is stopped from T3's start
   until you run `npm run db:migrate` at T3's end.**
2. **The bot's git, proven on the sandbox** (T5–T8): the run's worktree, commit and push, the startup checks, the
   smoke. Rows S1–S7, M1, M2, E3.
3. **The router and the coding worker, with no workspace handler yet** (T9–T12). Nothing changes on GitHub: the last
   `/approve` still stops at `workspace`.
4. **One coding job on the sandbox** (T13–T15): the workspace handler, its stops, the earlier suites moved to the
   `code` stop. Rows A1–A4, then the setup and env-file rows on `#A`, then the leftover rows on `#G` and `#H`.
5. **The queue** (T16–T17): the queued comment; a run that ends, closes or stops while its approval waits. Rows Q1–Q7
   on `#C`–`#F`.
6. **Invariants, docs, the rest of the matrix** (T18–T20). Rows I1–I4.

You review and commit at each checkpoint (I never commit). Every code task ends with `npm run typecheck && npm run
lint && npm test && npm run test:integration` green ("the four commands").

Row names used below (the spec's "Verification matrix", in its order): **S1–S7** Startup; **M1, M2** the smoke;
**A1–A4** a coding job until spec 9; **Q1–Q7** the queue; **L1–L3** leftovers; **C1–C4** the setup command; **E1–E3**
the env file; **I1–I4** invariants.

### When `npm run dev` must be stopped

| From | Until | Why |
|---|---|---|
| T2's start | — (no stop: you add two lines first) | T2 makes `WORKSPACE_REPO_PATH` and `WORKSPACE_WORKTREES_PATH` required: a `watch` reload without them fails. Add both to `.env` before T2 (today's code ignores them): `WORKSPACE_REPO_PATH=/Users/891944/Projects/sdd-agent-sandbox`, `WORKSPACE_WORKTREES_PATH=/Users/891944/Projects/sdd-agent-worktrees` |
| T3's start | your `npm run db:migrate` at T3's end | the regenerated Prisma client selects `webhook_events.parked_at` (WP3): every event query fails on an unmigrated database |
| Checkpoint 2's smoke | its end | `npm run workspace:smoke` builds into `dist/`, as `github:smoke` and `llm:smoke` do |
| Checkpoint 4's first row | the end of Checkpoint 4 | my instance on port 3000 with your tunnel and the dev database; from T13 on, a `watch` reload of yours would also run coding jobs on sandbox approvals |
| Checkpoint 5's first row | its end | the same |
| T20's rows | their end | the same |

From T7 on every start runs the workspace's startup checks (your `.env` must name the sandbox clone; checked
2026-11-29: its `origin` is `git@github.com:Hugoer/sdd-agent-sandbox.git`, SSH form, accepted; its `.git/config` holds
no rerouting setting). The worktrees folder is created at the first start. From T13 on your own `npm run dev` codes
sandbox approvals for real (worktrees, `npm ci`): fine for your own tries between checkpoints.

## The git probe

**Local half, run 2026-11-29 while planning** (git 2.50.1, Apple Git-155; a throwaway bare remote and clone in the
job's scratch folder, a fake `HOME` whose global config sets `user.*`, `commit.gpgsign=true` and
`credential.helper=osxkeychain`, a failing `pre-commit` hook in the clone, a developer branch `wip` with an uncommitted
change). Every assumption held:

| Assumption (spec) | Result |
|---|---|
| `GIT_CONFIG_GLOBAL=/dev/null` + `GIT_CONFIG_NOSYSTEM=1` hide the developer's settings (WGW5) | only the clone's own `.git/config` is seen; its `user.*` lose to `GIT_AUTHOR_*`/`GIT_COMMITTER_*`, its `commit.gpgsign` to `-c commit.gpgsign=false` |
| `fetch --no-tags --no-write-fetch-head <url> +refs/heads/main:refs/sdd-agent/base/main` run with `--git-dir=<clone>/.git` (WGW4) | ok; no `FETCH_HEAD`, `origin/*` untouched |
| `worktree add --detach <outside folder> <commit>` from `--git-dir` | ok |
| `-c core.excludesFile=<bot file>` per command (WG6) | the bot's `status --porcelain` is empty with `.env` in the folder; a plain `git status` shows `?? .env` |
| A commit with `-c core.hooksPath=/dev/null` and the bot's identity | the clone's failing hook didn't run; unsigned (`%G?` = `N`); author and committer the bot |
| `git worktree remove` without `--force` (WG4) | removes a folder whose only extras are ignored by the repo (`node_modules/`) or by the bot's per-command file (`.env`): the `-c` reaches its internal status. Without the bot's file it refuses; a tracked change → refused |
| `worktree prune` after a person's `rm -rf` | the entry is gone, but so is every other missing worktree's (yours too); after the review, `git worktree remove <the missing folder>` clears only that entry (exit 0, another missing one still registered): WP36 |
| A `.gitignore` with `!.env` (WG6's second guard) | `add -A` stages `.env` despite the bot's file: the commit check is needed |
| `check-ref-format --branch` | accepts `agent/42-run-2-split-a-bill-evenly`, refuses `…a..b` |
| The developer's clone afterwards | still on `wip`, the same `status`, the hook in place, no `extraheader` |

**GitHub half (T0):** what only GitHub answers: the token as an `AUTHORIZATION: basic` header through
`GIT_CONFIG_COUNT` on a fetch and a push (WGW6), and the error texts the fetch's classifier needs (WP17).

**Run 2026-11-29 (T0)**, with the developer's OK (git 2.50.1, Apple Git-155, Node 24; a throwaway script, one
installation token for `Hugoer/sdd-agent-sandbox` minted as `getPushCredentials` does: GitHub gave `contents: write`,
`metadata: read`, that one repository; never printed, revoked at the end with `DELETE /installation/token`; a fresh
`git init` folder in the job's scratch space; every command with WGW5's `-c` list and WGW8's environment for the bot's
git, the header in `GIT_CONFIG_COUNT/KEY_0/VALUE_0`). **GitHub accepts the header: WGW6 stands, no `GIT_ASKPASS`.**
The sandbox and this repo are public.

| Step | Result (git's words verbatim) |
|---|---|
| 1. `ls-remote <url> refs/heads/main`, the header | exit 0: `cee239d…  refs/heads/main` (a tab between) |
| 2. the same, a wrong token in the header | exit 128: `fatal: could not read Username for 'https://github.com': terminal prompts disabled`. GitHub answers a bad header with 401 even on a public repo, and git, with no credential helper and no prompt, can't ask for another credential: the header is sent |
| 3. `fetch --no-tags --no-write-fetch-head <url> +refs/heads/main:refs/sdd-agent/base/main`, the header | exit 0: `* [new branch]      main       -> refs/sdd-agent/base/main`; the ref = step 1's SHA; no `FETCH_HEAD`; the folder's only ref |
| 4. `push --dry-run <url> <sha>:refs/heads/probe/spec8-20261129121020`, the header | exit 0: `* [new branch]      cee239d… -> probe/spec8-20261129121020`; then `ls-remote <url> 'refs/heads/probe/*'` lists nothing: nothing was created |
| 4. the same push without any header | exit 128: `fatal: could not read Username for 'https://github.com': terminal prompts disabled` |
| 5. a fetch of an unknown branch, the header | exit 128: `fatal: couldn't find remote ref refs/heads/sdd-agent-probe-missing-20261129121020` |
| 5. a fetch of a repo the token can't see (a name that doesn't exist), the header | exit 128: `remote: Repository not found.` then `fatal: repository 'https://github.com/Hugoer/sdd-agent-probe-missing-20261129121020.git/' not found`. GitHub's troubleshooting page gives the same error for a repository you have no permission for (not tried: no private repo here) |
| 5. a fetch with a wrong token in the header | exit 128: the same `could not read Username …` line as step 2 |
| 6. `ps -axww -o pid=,command=` every ~10 ms while the fetch (10 listings) and the push (6) ran | the token and its base64 form in no listing; git's lines hold the URL only (`git -c … fetch --no-tags --no-write-fetch-head https://github.com/Hugoer/sdd-agent-sandbox.git +refs/heads/main:refs/sdd-agent/base/main`, `git-remote-https <url> <url>`). `ps -E` (environments) shows it, to this macOS account only (and root): accepted, that account can already read the bot's `.env` and App key |
| 6. the folder's `.git/config` after every command | no `extraheader`, no token (its `[core]` lines only) |

**For WP17's classifier (T4):** with the bot's settings, GitHub's refusal of a token reads `could not read Username
for 'https://github.com': terminal prompts disabled`, never "Authentication failed" (git prints that only for a
credential it asked for, and the bot gives git none to ask). The permanent texts: `couldn't find remote ref`,
`Repository not found`, `could not read Username` (seen), and, not seen but kept for a refusal GitHub words another way,
`returned error: 403`, `returned error: 404`, `Authentication failed`, `Invalid username or token`.

**Fallbacks** (each decided before the code that needs it): the header refused → `GIT_ASKPASS` (a bot-owned script in
`<WORKSPACE_WORKTREES_PATH>/.sdd-agent/` answering `x-access-token` and the token from one environment variable; the
URL `https://x-access-token@github.com/…`), WGW6 amended in T1; a future git where `worktree remove` ignores the `-c`
→ the bot deletes its own env copy first (the only file it adds); `core.excludesFile` ignored → the bot filters the env
file's path out of its own `status` output, and the commit check stays.

## Build-time decisions (not in the spec; to confirm with this plan)

Each told as what happens on GitHub. WP1, WP2 and WP32 change something you can see and have a real choice
(Questions 1–3; WP32 from the review); WP3 and WP33 change nothing on GitHub in a one-instance setup but have a real
choice (Write-time decisions 1–2; WP33 from the review). The other rows follow from the rule named in their row; WP31
and WP34–WP36 add code guards for rules the spec already states (the review's fixes with no choice are marked
"review").

| # | On GitHub | My guess (and the alternative) | Spec lines it changes |
|---|---|---|---|
| WP1 | Bob's `/approve` on #2 is being coded (`npm ci` runs). The app restarts (a `kill -9`, or your `npm run dev` reloading after a file change). Meanwhile Carla closed #2. | **Confirmed 2026-11-29 (Question 1).** The job's `/approve` goes **straight back to the coding queue**: a shutdown puts its own event back (`WAITING_WORKSPACE`, the attempt taken back); after a `kill -9`, the startup reset puts the workspace lease's holder back as `WAITING_WORKSPACE` when it is still `PROCESSING` (review: a crash inside `finish`, after the final status, must not re-queue a finished approval), and every other `PROCESSING` event becomes `PENDING` as today. At its turn the queue's rows apply: the closed issue gets WGW13's retryable stop ("this issue was closed while its approval waited … Reopen it first"), reopen + `/retry` continues. *Alternative (the spec as written, WGW3, WGW17, WGW27):* it becomes `PENDING` and the normal worker hands it back; with #2 closed, the normal worker answers spec 5's "This issue is closed, so `/approve` did nothing. Reopen the issue, then comment `/approve` again", and after reopening a new `/approve` gets "already approved": a dead end, only a restart of the run helps. | WGW3 (the crash example), WGW17, WGW27, "Testing strategy" (the crash rows), `CodingJobHooks` |
| WP2 | Bob's `/approve` on #2 waits 20 minutes behind #1. Meanwhile Bob loses Write on the repo, or GitHub's API fails for a minute right at #2's turn. | **Confirmed 2026-11-29 (Question 2).** At its turn the approval **keeps the access it had when it was handed off**: the coding worker's pass reads the event's input again from the stored payload (intake's payload rules, no `getAccessLevel` call), then the router as for any event. A GitHub failure after that point is row 28's retryable stop with its comment. *Alternative (the spec as written: "intake, the session lease, …"):* intake runs again; Bob gets spec 2's "only Approvers can approve" after the queued comment told him it counts, and a GitHub outage at the turn ends the event `FAILED` silently (an intake failure has no stop, IA9): #2 sits in `ready-for-dev` with nothing queued, a new `/approve` gets "already approved", only a webhook redelivery or a restart helps. | Behavior step 3 ("intake, …"), WGW3 |
| WP3 | No difference. | **Confirmed 2026-11-29 (Write-time decision 1;** asked first "why does a run stop?": the WG12 timeline, another event of the issue failing for good while the approval waits, row 28**).** A parked approval (row 40, WG12) is a `WAITING_WORKSPACE` event with **`webhook_events.parked_at` set**. The router writes it inside the pass, under the issue's session lease (review: a `/retry` between the park decision and a later write would find nothing to release and leave the approval parked on a running run); `/retry`'s release clears it whatever the event's status, and sets `available_at` to now; the coding worker's put-back never touches it and claims only rows with `parked_at` null; "ahead" (WGW14) and "has to wait" skip parked rows (WP24). One more column in the migration. *Alternative:* no column, a far-future `available_at` (year 9999) as the mark: nothing to migrate, but `db:events` shows it as "waiting until 9999", the counts need the magic date, and a query that forgets it counts a parked approval as ahead. | "Owned tables" (`WebhookEvent`: `WAITING_WORKSPACE` and `parked_at`), the migration line |
| WP4 | The queued comment's forms (WG2, WGW14), each with the marker `<!-- sdd-agent:workspace-queued:<job id> -->`. | (a) holder named, none ahead: "⏳ [Your `/approve`](…) counts. The bot codes one issue at a time and is coding #1 now. This issue's code starts right after it, so there's nothing to do." (b) holder named, N ahead: "… is coding #1 now; 1 more approval is ahead of this one. This issue's code starts by itself, so there's nothing to do." ("2 more approvals are"). (c) holder not named: "… is busy with another coding job" + (a)'s or (b)'s end. (d) **no job running yet, N ahead** (the second between a hand-off and the coding worker's claim, which the spec doesn't word): "⏳ [Your `/approve`](…) counts. The bot codes one issue at a time; 1 approval is ahead of this one. This issue's code starts by itself, so there's nothing to do." (e) after a `/retry` (WP28), no link: holder named "⏳ Run 2 continues after the bot's current coding job (#1)", holder not named "⏳ Run 2 continues after the bot's current coding job", no job yet "⏳ Run 2 continues after the approvals ahead of it", each + (a)'s or (b)'s end (review). Plain text instead of the link when the event has none (spec 2's signed test requests). Rule: WGW14's pieces; (d) is (b) without a holder. | WGW14 (forms d, e) |
| WP5 | The `WS_DIRTY` and `WS_SETUP_FAILED` comments render as two lists (the files, then what to do). | The file list uses `*` bullets and the steps `-` (CommonMark starts a new list when the marker changes; with one marker GitHub joins them into one spaced list); spec 5's restart line follows the body after a blank line, as for every work-result stop. File names in code spans sized to their backticks. Rule: the spec's examples. | — |
| WP6 | The two other workspace stops (spec 5's failure format adds "Fix the cause, then comment `/retry` …" and the restart line). | `workspace-fetch`: "⚠️ **Run 2 stopped at step `workspace`:** GitHub refused the bot's fetch of `main`: the branch doesn't exist or the App can't read the repo. (`workspace-fetch`)". `workspace-folder`: "… the folder `42-run-2` in `WORKSPACE_WORKTREES_PATH` isn't one of the clone's worktrees, so the bot didn't touch it; move it away. (`workspace-folder`)". Never git's own error text (it may hold paths). Rule: WGW20, WGW26. | WGW26 (the two messages) |
| WP7 | #2's run is cancelled while its approval waited after a pass that showed the sign (a transient error put it back in the queue). | `bot: working` comes off in the cancel's own job: after the run ends, the cancel runs spec 13's pending removal again (the mark now names a finished event). Rule: BF3 (the sign comes off when the event is finished for good). | — |
| WP8 | Row 37's `/approve` in `executing` goes back to the claim; any other `/approve` there keeps row 36's "has nothing to approve: run N is writing the code". | The router asks spec 7's gate in `executing` too, and the gate answers there as in `ready-for-dev` with nothing waiting (`done` when this event made the run's last approval, else `already-approved`, also when no document is approved: no throw): one condition in `DocumentsGate.verdict`. In `executing` the router keeps only `done` and passes every other verdict on as null (review: `DocumentsHandler.reply()` answers a non-null verdict with spec 7's "already approved", not row 36's text): `decide()`: `executing` + `done` → row 37; anything else → row 36's reply, unchanged. Rule: row 37 ("spec 7's `approveEventId`"); WorkflowModule never reads `task_documents` itself. | "Changes to earlier specs" → spec 7 (was "no code change") |
| WP9 | No difference. | **`ProcessResult`** gains `{ status: 'WAITING_WORKSPACE'; parked?: true }`; **`EventProcessor.process(event, pass?)`** with `pass = { workspaceTurn: true }` from the coding worker (optional, so every scripted processor compiles). The normal worker writes a hand-off as `WAITING_WORKSPACE`, `attempts` 0 (the coding worker's pass gets its own three), `available_at` now, no `processed_at`. | Contracts (`ProcessResult`) |
| WP10 | No difference. | **The coding loop lives in `EventsWorker`** (the spec's "a second loop in the worker"), with its own timer chain and `drainCodingOnce()`; both loops start after the crash reset and the recovery hook. **`CodingJobHooks`**: `take(event)`, `finish(event, end)` (`end`: `{ final: true, status }` or `{ final: false }`), `abort()` (WGW27: stop the running command), `interrupted()` (WP1: the lease holder's event id). **`InterruptedError`** (`src/contracts/interrupted-error.ts`, review): "this pass was interrupted, put it back"; the failure rule never counts it as final (or a shutdown on a third attempt would stop the run), and the coding loop puts its event back with the attempt taken back. Hooks are optional in the worker: none registered → no coding loop and one startup line saying so (the unit tests of the normal loop stay as they are); `WorkspaceModule` always registers them, and a second registration throws. | Contracts (`CodingJobHooks`) |
| WP11 | No difference. | **Claim, then take:** the coding worker turns the oldest due `WAITING_WORKSPACE` row (not parked) into `PROCESSING` with a guarded update, then calls `take()`; a refusal puts it back unchanged (the attempt taken back) and ends the drain. So a live job's lease holder is always a `PROCESSING` event, and WGW3's "free when its holder isn't `PROCESSING`" can't free a lease between a take and its claim (two instances). | WGW3 (one line: the order) |
| WP12 | No difference. | **A coding pass's results:** `DONE`/`IGNORED` final as in the normal worker; `WAIT` (the issue busy) → back to `WAITING_WORKSPACE` after the delay, attempt taken back; parked (row 40; `parked_at` already written by the router, WP3) → `WAITING_WORKSPACE`, attempt taken back; an `InterruptedError` (a shutdown, a signal the bot didn't send, WP18) → back now, attempt taken back; any other thrown error → the shared failure rule: final → `FAILED` and the failure hook, else back to `WAITING_WORKSPACE` with 5 s / 30 s; a `WAITING_WORKSPACE` that isn't parked (a hand-off inside a turn: a bug) → an error, retried. `finish` runs after every pass, in `finally`. | — |
| WP13 | No difference. | **The job row's outcome:** the handler records `ready` (it returned `WS_CLAIMED`), `dirty` or `failed` + cause (a setup stop) in an in-memory record of the pass; `finish` takes it, or else derives the outcome from what the pass left: the run stopped on this event → `closed` (`issue-closed`) or `failed` + its cause; `IGNORED` `run-ended` → `dropped`; any other `IGNORED` (stale, intake) → `ignored`; `FAILED` → `failed` with the run's stop cause or `internal-error`. A pure function `jobEnding()`, unit-tested. A pass that isn't final changes no column but the lease (WGW19). **Which row a hand-off uses** (review): the event's open row when it never took the workspace (`started_at` null: a hand-off retried, or a crash between the coding worker's claim and its take); a new row when the open one has `started_at` (a `/retry` landing while the coding worker still runs `finish` for that same `/approve`: that pass ends its own row). Every end write is `… WHERE ended_at IS NULL`, so a second one changes nothing. | — |
| WP14 | No difference. | **Who guards which `workspace_jobs` write:** the hand-off and the preparation run inside the router's pass, so they assert the session lease (as every per-issue table); the job's end runs after the pass (the session lease is released by then), so it asserts the **workspace lease** (its holder ends its own job); the cancel hook's `dropped` rows run in the cancel's job (session lease). | "Owned tables" (`WorkspaceJob`'s guard) |
| WP15 | No difference. | **The workspace lease row** is one `INSERT … ON CONFLICT (id) DO UPDATE … WHERE <free>` (WGW3's four "free" cases), so a truncated table (the test reset) needs no seeded row; renew and release match the holder. "Held by an event that isn't `PROCESSING`" counts only for a holder that is a `webhook_events` row (review): the smoke's holder, which isn't one, is free only once expired, so it blocks a coding job while it runs (it renews its own lease). | WGW3 (one line) |
| WP16 | No difference. | **`WorkspaceError`** lives in `src/contracts/workspace-error.ts` (`stopCauseOf()` in `src/workflow` reads it; WorkflowModule never imports `src/workspace`), `extends StepConfigError` (permanent), with `code: 'workspace-fetch' \| 'workspace-folder' \| 'workspace-push' \| 'workspace-env-file'` (not `cause`: every `Error` has one) and a message safe to post. `workspace-env-file`: the commit that holds the env file (WG6), no stop until spec 9. | WGW26 (the class's place, the fourth code) |
| WP17 | No difference. | **The git runner:** `execFile('git', ['-c', …WGW5, ...args], { cwd, env })`; clone commands with `--git-dir=<clone>/.git` (never the developer's working tree); WGW8's environment plus `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, `GIT_TERMINAL_PROMPT=0`; the token only through `GIT_CONFIG_COUNT/KEY_0/VALUE_0`; the identity only on `commit`; time limits 10 min for fetch and push, 2 min for the rest; `maxBuffer` 64 MB; `GitError` (exit code, stderr, the args, never the environment). **The fetch's classifier:** "couldn't find remote ref", "Repository not found", "returned error: 403/404", "Authentication failed", "Invalid username or token" → permanent `workspace-fetch`; anything else (DNS, refused, timeouts, 5xx) → transient `ProviderError` (retried, then `provider-error`). T0 fixes the exact texts (done 2026-11-29: a refused token reads "could not read Username", added; "The git probe"). | WGW26 (the classifier) |
| WP18 | No difference. | **The setup command runs with `spawn`** (`shell: false`, what `execFile` does underneath) so the output is read as a stream and only its tail kept: `execFile` buffers everything and kills the command past `maxBuffer`. It runs in its own process group, and every kill goes to the group (npm's own children too). 15 minutes, then `SIGTERM`, `SIGKILL` 10 s later; `abort()` does the same on a shutdown and the pass ends with an `InterruptedError`. **A signal the bot didn't send** (review: a `nest start --watch` reload sends `SIGTERM` to every child process of the app before the app itself; Ctrl+C sends `SIGINT`): `SIGTERM`, `SIGINT` or `SIGHUP` → an `InterruptedError` (put back, never `WS_SETUP_FAILED`); any other (`SIGKILL` from the system, a crash) → a transient error ("the setup command was stopped by `SIGKILL`, not by the bot"), so three in a row end in row 28's stop. | WGW9 ("run with `execFile`"), WGW27 |
| WP19 | `WORKSPACE_ENV_FILE_NAME=apps/web/.env.local` is accepted; `.env test` is refused at startup. | Besides the spec's rules (relative, no `..`, not under `.git`): letters, digits, `.`, `_`, `-`, `/` only, so the bot's ignore line `/<name>` needs no escaping. | §5 / "Configuration" (one rule) |
| WP20 | No difference. | **The bot's ignore file** is `<WORKSPACE_WORKTREES_PATH>/.sdd-agent-ignore`, written at startup with one line `/<WORKSPACE_ENV_FILE_NAME>` (anchored at the worktree's root); both guards (the ignore file, the commit check) use the configured name even when `WORKSPACE_ENV_FILE` is empty. | — |
| WP21 | No difference. | **Two Nest modules in `src/workspace`:** `WorkspaceGitModule` (the runner, worktrees, env file, setup command, `WorkspaceService`, the lease, the startup checks; imports `GitHubModule`, `SecretScanModule`) and `WorkspaceModule` (the handler, `WorkspaceJobsStore`, the hooks, the comments; imports the first, `EventsModule`, `WorkflowModule`, `GitHubModule`). The smoke builds a context with `WorkspaceGitModule` only: no worker, no handler. | WGW24 (one more module) |
| WP22 | No difference (startup lines). | **Startup:** `WorkspaceStartupError`, caught in `main.ts` like `GitHubStartupError` (one line, exit 1); every "outside"/"inside" check compares real paths (`/var` is `/private/var` on macOS); the rerouting check reads the clone's settings with the bot's isolation (includes followed) and refuses `url.<x>.insteadOf` / `pushInsteadOf` whose value is a prefix of the push URL `https://github.com/<TARGET_REPO>.git`, any `http.extraheader` (scoped to `https://github.com…` or unscoped), and `http.sslVerify` false for it. | WGW15 (the exact rules) |
| WP23 | No difference. | **The test fixture:** `test/global-setup.ts` creates, fresh per run, a bare remote, a clone (`origin` = `https://github.com/test-owner/test-repo.git`, never fetched: the bot fetches the URL `getPushCredentials` gives) and the worktrees folder under `os.tmpdir()/sdd-agent-test-workspace/`; `testEnv` names them; the fake `RepoProvider` gets a settable `remoteUrl` (default unchanged), and `startApp` points it at the bare remote's `file://` URL. `startApp({ workspace, codingHooks })`: a scripted handler or hooks (registered directly while no module provides them, T11–T12; overriding `WorkspaceHandler` / `WorkspaceJobHooks` from T13); `workspace` defaults to a `step-not-built` stub from T13 until T15, then `'real'`. **Per test** (review: suites reuse issue numbers, and a kept `7-run-1` would stop the next suite's job): `resetDatabase()` also resets the fixture (every worktree of the fixture clone removed with `--force`, a test-only command outside the bot's runner, the folder emptied, the bare remote's branches but `main` deleted). The fixture's own git commands run isolated too (`GIT_CONFIG_GLOBAL=/dev/null`, an explicit identity), so a developer's `commit.gpgsign` can't break `global-setup`. | — |
| WP24 | The queued comment's "N more approvals" count. | "Ahead" counts `WAITING_WORKSPACE` events not parked, received before this one, whatever their `available_at` (WGW14). "Has to wait": a live holder other than this event (its event `PROCESSING`, the lease not expired), or another event with an open job row that is `PROCESSING` (review: a coding pass between its claim and its take holds nothing yet), or one ahead. The holder named is the lease's, else that `PROCESSING` row's run; never this event itself (review: a `/retry` landing while `finish` still runs for the same `/approve` must not get "is coding #A now" on #A). | WGW14 (parked ones don't count; the holder) |
| WP25 | No difference. | **The cancel hook's rows:** it ends the run's open rows whose event is `IGNORED` `run-ended` (dropped by this cancel) or that never took the workspace (`started_at` null: a hand-off whose event failed); a row a coding pass is finishing has `started_at` set and an event that isn't `IGNORED` `run-ended`. A pass that ended before its handler ran (a WAIT, a park, rows 38 and 39, stale) also has `started_at` null, so the hook and that pass's `finish` may both end the same row: the second write changes nothing (`WHERE ended_at IS NULL`, WP13; review). It runs no git: a folder of the run left by a crashed pass is recorded `kept` (a person's, listed at startup), else `none`. | WGW12 (which rows), WGW23 (a `dropped` row's `kept` folder may be clean) |
| WP26 | `npm run workspace:smoke` prints `PASS` lines, the commit's URL and the two commands that delete its branch. | Holder id random (refused when a live job holds the workspace: "stop the app first"); folder `smoke-<UTC yyyymmdd-hhmmss>`; one file `.sdd-agent-smoke/<time>.md`; the branch also stays in your clone (worktrees share branches): the printed commands delete it there and on GitHub. Its check of your global `user.name` runs outside the bot's runner (a plain read with your own environment: the runner hides global settings by design; review). | WGW22 (the local branch) |
| WP27 | No difference. | **Three invariant scripts:** `scripts/workspace-git-invariants.mjs` (WGW23); spec 13's invariant 3 also accepts a 🚀 on an `/approve` whose event has a `workspace_jobs` row with `started_at` inside its working window (WG8: the sign without a model call); spec 7's invariant 8 also checks runs with a job row that started or a stop at `code`. | "Changes to earlier specs" → specs 7, 13 (their scripts) |
| WP28 | No difference. | The `/retry` form (WP4 e) is chosen when the event already has an ended job row (a `/retry` re-queues the same `/approve`; WGW17's new row). | — |
| WP29 | No difference. | The env file's copy gets mode `0600` and its folders (`apps/web/`) when the name is nested. | — |
| WP30 | No difference (log lines). | The spec's "Logging" lines, plus `coding worker: WorkspaceJobHooks` (or `coding worker: none registered`, a `log` line, not an error) next to spec 5's `event processor: …` line, and `#2 run 1: worktree 2-run-1 kept (setup changed files)`. | "Logging" |
| WP31 | No difference. | **The runner refuses what the spec's "Never" lists, in code** (deterministic guardrails): in the clone only `fetch`, `worktree add\|remove\|list`, `rev-parse`, `config --get`/`--get-regexp` and `--version`, always through `--git-dir`; `check-ref-format` anywhere (review); elsewhere only inside a folder whose real path is in `WORKSPACE_WORKTREES_PATH`; never `reset --hard`, `clean`, `branch -d/-D`, `checkout`, `worktree prune` (WP36), `worktree add\|remove` with `-f`/`--force`, `push` with `--force`/`-f`/`--delete` or a `+` refspec. A refused call throws before git runs (a bug, never a stop). | "Git as the bot" → "Never" (now enforced) |
| WP32 | Ana's `/approve` on #2 came first and the workspace is free, but at that second someone comments on #2 (its session lease is busy for a moment); Carla's `/approve` on #3 arrived just after. | **Confirmed 2026-11-29 (Question 3, review).** **#2 keeps its place:** the coding worker always takes the oldest approval that isn't parked; when that one is in a short wait (5 s for a busy issue, 5–30 s before a retry), it waits for it instead of taking a younger one. #3 waits ≤ 30 s more and still gets its queued comment (WP24: one ahead). *Alternative (WGW2 as written, "may be passed"):* #3's job starts and #2 waits the whole of #3's job (minutes) **with no queued comment**: its hand-off didn't have to wait, and the comment is only posted at a hand-off. The spec's queue table ("back to the queue for 5 s, keeping its place") then gets corrected to WGW2. | WGW2, the queue table |
| WP33 | Only with two app instances on one database (none in this setup). | **Confirmed 2026-11-29 (Write-time decision 2, review).** **Two instances on one database aren't supported**, said in the spec: instance B's startup reset takes instance A's live events (spec 5's reset already turns every `PROCESSING` row back, also A's normal ones), and with the lease's "held by the same event" rule both would code `42-run-2`. The edge case "the workspace lease keeps one coding job at a time" is replaced by that sentence; WGW14's "busy with another coding job" form stays for a holder that can't be named. *Alternative:* a token per pass on the lease, and a reset that sends a coding holder back only once its lease has expired: two instances then never code one run twice, but spec 5's reset still breaks normal events with two instances, so the support stays partial. | Edge cases ("Two app instances"), WGW3 |
| WP34 | No difference. | **A setup command left running by a `kill -9`** (review: it keeps writing into its folder, and `npm` writes by absolute path, so into the folder the next pass creates again): while it runs, its process id and start time sit in `<WORKSPACE_WORKTREES_PATH>/.sdd-agent/<folder>.setup` (removed when it ends); before a pass touches the run's folder, a recorded command still alive with the same start time (`ps -o lstart=`, so a reused process id is never killed) gets its group killed (`SIGTERM`, `SIGKILL` 10 s later). | WGW10 (one line) |
| WP35 | A final failure of the coding pass (or any pass) takes `bot: working` off at once, even when another event of the issue is waiting for the lease. | The sign comes off inside the lease, right after T10's stop (review: the failure hook claims the lease again and can lose it to the waiting event, leaving the label for that event's pending removal). The hook keeps doing it when it can (it's idempotent). | WGW25 (the sign) |
| WP37 | No difference (a developer's global git attributes never reach the bot's git). | **Confirmed 2026-11-29 by Hugo (before T4).** Found while building T2: with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`, git still reads `~/.config/git/attributes` and `~/.config/git/ignore` (defaults, not settings; checked with a fake `HOME` on git 2.50.1: a global `secret.txt` ignore line and `* eol=crlf` both applied). The bot's `-c core.excludesFile` already replaces the ignore file; the runner adds **`-c core.attributesFile=/dev/null`**, and T4's integration test puts a global attributes file in the test `HOME`. *Alternatives:* a bot-owned empty `HOME` for the bot's git (hides every file under `~`, but changes WGW8); accept global attributes. | WGW5 (one more `-c`) |
| WP36 | No difference (your own worktrees, if you have any, are never pruned). | **No `git worktree prune`** (review: it also drops your own worktree entries whose folder is missing, e.g. on a disk that isn't mounted): when the run's own folder is missing but still registered (`prunable` in `worktree list --porcelain`), `git worktree remove <that folder>` clears only that entry (checked 2026-11-29 on git 2.50.1: exit 0, your other prunable entry still registered). | WGW10 ("`git worktree prune` runs first"), "Git as the bot" |

**Fixes to the spec with no choice (applied in T1, each marked "2026-11-29, plan"):**
- **Contracts:** `CodingJobHooks` as WP10 (`finish(event, end)`, `abort()`, `interrupted()` if WP1 holds);
  `ProcessResult` and `EventProcessor.process(event, pass?)` as WP9; `WorkspaceService`'s names fixed (T5, T6):
  `prepare(job)`, `commit(folder, { branch, message })`, `push(folder, { branch, baseCommit })`, `branchName(issue,
  run, title)`, `runCommand(folder, program, args)`.
- **WGW3:** claim, then take (WP11); the "not `PROCESSING`" rule only for event holders (WP15).
- **WGW9, WGW27:** `spawn` in its own process group; a signal the bot didn't send (WP18); `InterruptedError` (WP10).
  **WGW10:** no global `prune` (WP36); a command left running by a `kill -9` is killed first (WP34). **WGW25:** the
  sign comes off inside the lease (WP35). **WGW26:** WP6's messages, WP16's class and codes, WP17's classifier.
- **WGW13's `/approve` on a closed issue in the normal worker** is unchanged (RL19's reply); with WP1 a coding job's
  approval never comes back that way.
- **"Changes to earlier specs":** spec 2 (WP2's `reread`, if confirmed), spec 7 (WP8's condition; its invariant 8,
  WP27), spec 13 (its invariant 3, WP27).
- **WGW14:** forms (d) and (e) (WP4); parked rows don't count, and the holder is never the event itself (WP24).
  **WGW17:** which row a hand-off uses; end writes only once (WP13). **WGW12, WGW23:** WP25.
- **"Testing strategy":** the existing suites and tests listed below ("Existing tests and code"), in T15.
- **Matrix:** Q1 and Q2 run as one sequence of three approvals (`#D` shows form a, `#E` form b); Q5 and Q7 use
  `/retry`s of stopped runs to get an approval waiting (Checkpoint 5's order); Q4 runs before Q3 and Checkpoint 5 uses
  `sleep 180` (review: `#F`'s Grill call holds the normal worker, so Q4's events would queue behind it and land after
  `#D`'s turn); the setup-command and env-file rows run on `#A` by `/retry` (one issue, no model call: Checkpoint 4's
  order); E3 ticks at Checkpoint 2 (T6's test).
- **WGW2:** "may be passed" → the oldest approval keeps its place, also during a short wait (WP32, confirmed); the
  queue table's "keeping its place" stands. **Edge cases:** "Two app instances on one database" → not supported
  (WP33, confirmed); WGW14's "busy with another coding job" form stays for a holder that can't be named.

## Existing tests and code this plan changes (grep, 2026-11-29)

Every construction, literal, fixture and asserted text the plan changes, grepped across `src/**/*.spec.ts`, `test/**`
and `scripts/**` (`workspace`, `stopStep:`, `step-not-built`, `WS_BUSY`/`WS_DIRTY`/`WS_CLAIMED`, `wait-workspace`,
`RouterState`, `state(`, `StepContext` literals (none outside the router), `CancelContext`, `toHaveBeenCalledExactlyOnceWith(event,
input)`, `ProcessResult`, `new RunService(`, `requeue`, `acceptRetry`, `cancel(`, `status === 'PENDING'`,
`remoteUrl`, `TRUNCATE`, `startApp({`, the invariant scripts' `stop_step` and 🚀 checks). Each row belongs to the task
named; a task isn't done until its rows pass.

- **Configuration** (T2): `src/config/env.schema.spec.ts:17–24` (the `valid` fixture gains the two required paths)
  and `:44–58` (`toEqual` over every default gains `WORKSPACE_SETUP_COMMAND: ''`, `WORKSPACE_LEASE_SECONDS: 300`,
  `WORKSPACE_ENV_FILE: ''`, `WORKSPACE_ENV_FILE_NAME: '.env'`); `test/test-env.ts` (the six values); `.env.example`.
- **The truncate list and the row literal** (T3): `test/db.ts:12` gains `workspace, workspace_jobs`;
  `test/fixtures/github/payloads.ts:252–275` (`storedEvent()` builds a whole `WebhookEvent`, about 40 callers, and
  `tsconfig` covers `test/`) gains `parkedAt: null` (review).
- **The fake's `remoteUrl`** (T5): `test/fakes/in-memory-repo-provider.ts:83–91` (a settable field, default as today,
  so `test/fakes/in-memory-repo-provider.spec.ts:182` stays green); `test/app.ts` sets it for every app.
- **`decide()`** (T9): `src/workflow/decide.spec.ts:97–109` (`state()` builds a `RouterState` literal: gains
  `workspaceTurn: false`), `:570–574` (row 21: `WS_BUSY` → `WS_QUEUED`), `:576–592` (row 22: `retryable: true`); the
  test at `:563–567` (an `APPROVE` in review with no verdict throws) stays: `executing` with no verdict is row 36, no
  throw. `src/workflow/stop-cause.spec.ts:84–94` (unique causes: the two new ones keep it green). In the same task,
  because the compiler checks them (review): `src/workflow/router.service.ts:700–718` (`stateOf()` returns a
  `RouterState` literal: gains `workspaceTurn: false`) and `:335–425` (`act()`'s switch has no default: a `park` case
  that throws, as `wait-workspace` does today, until T11).
- **The router's types** (T11): `src/workflow/step-handler.registry.ts:52–55` (`CancelContext`'s `Omit` gains
  `'workspaceTurn'`, or the router's `cancelBlocks({…})` literal at `router.service.ts:502–508` fails to compile);
  `src/workflow/workflow-event.processor.spec.ts:62–77` (`route` is called with a third argument `{ workspaceTurn:
  false }`); `src/workflow/router.service.ts:417–420` (the `wait-workspace` throw goes).
- **The gate** (T11): `src/documents/approval-check.ts:125–137` (`executing` answered like `ready-for-dev` with nothing
  waiting, `already-approved` instead of a throw when nothing is approved) + a case in
  `src/documents/approval-check.spec.ts`; `test/documents-replies.integration.spec.ts:213–232` (`/approve` in
  `executing` set by SQL, the Spec not approved → row 36's "has nothing to approve: run 1 is writing the code") must
  stay green as it is (review: WP8's null for every verdict but `done`).
- **The worker** (T10, T12): `src/events/events.worker.spec.ts` stays as it is (no hooks registered → no coding
  loop; its stub database counts every `findFirst` as a claim); `test/worker.integration.spec.ts` keeps its rows (the
  failure rule moves to `src/events/failure-rule.ts` unchanged).
- **The test app** (T12, T13, T15): `test/app.ts:80–86` (`ManualEventsWorker` starts neither loop; `drainCodingOnce()`
  is the base class's), `:169–197` (`StartOptions.workspace`), `:233–275` (the override, as `grill` and
  `documents`).
- **`/retry` and the cancel** (T17): `test/workflow-tables.integration.spec.ts:33–40` (`FailingRequeue extends
  EventsService`) and `:265–285` (`new RunService(prisma, leases, …)`: the constructor doesn't change; the rollback
  test gains a parked approval that stays parked).
- **The sweep** (T12, review: from T12 on a `kill -9` puts the holder back as `WAITING_WORKSPACE`, and Checkpoint 4's
  L1 restart would otherwise take its sign down): `src/workflow/startup-sweep.service.ts:89–91` (`WAITING_WORKSPACE`
  counts as unfinished); `test/bot-feedback-recovery.integration.spec.ts:276` (`event(status)` accepts
  `WAITING_WORKSPACE`, one new case).
- **The `workspace` stop moves to `code`** (T15; 16 assertions, 4 suites, each through `deliverAndCode()`: store,
  the normal drain, the coding drain, the normal drain again):
  - `test/bot-feedback.integration.spec.ts:111–120` (`readyWithoutStop` clears the stop by SQL: the `code` stop now,
    `status_before_stop` `executing` → the helper also sets `ready-for-dev`), `:133–160` (the Plan's `/approve` →
    `ready-for-dev`, `executing`, then the `code` stop: labels `['ready-for-dev', 'executing', 'needs-human']`; its
    `/retry` restores `executing`, row 37 sets `ready-for-dev`, the job runs, the same stop, `stops: 2`, NO reply),
    `:162–175` (`spec-code`: the same labels), `:629–645` (the last `/approve`: the hand-off shows NO sign; the coding
    pass shows 🚀 + the label and takes it down: `sign()` = `['🚀 6703', 'label on', 'label off']`, both times set;
    the event `FAILED` at `code`).
  - `test/documents-replies.integration.spec.ts:236–253` (two `/approve` a second apart: the first is handed off, the
    second gets spec 7's "already approved" reply naming the Spec, not "Run 1 is stopped"; then the `code` stop;
    `actionRows` → `[{ result: 'already-approved' }]`).
  - `test/up-to-date-approvals.integration.spec.ts:224–280` (four assertions) and `:624–645` (one).
  - `test/documents-plan.integration.spec.ts:325–360`, `:399`, `:406–425`, `:429–475` (the `/retry` of the stop: now
    the `code` stop's, re-queued `/approve` → hand-off → job → the same stop, `stops: 2`, `retries: 1`, NO question),
    `:501–545`, `:547–556`.
- **Invariant scripts** (T18): `scripts/bot-feedback-invariants.mjs:53–97` (`checkRockets`) + its `.spec.mjs`;
  `scripts/spec-plan-approvals-invariants.mjs:285–305` (`checkWorkspace`) + its `.spec.mjs:349–355`.
- **Docs** (T19): `docs/guides/setup-github-agent-local.md:41`, `:618–619`, `:1037–1038`, `:1179` (the `workspace`
  stop → the `code` stop), a new section; `README.md:33`; `AGENTS.md` (State).

## Task List

### Phase 0: Before any code

- [x] **Task 0: The GitHub half of the git probe (throwaway; your OK for the App token and one dry-run push)** (done
  2026-11-29: GitHub accepts the header, WGW6 stands; the texts in "The git probe")

**Description:** A throwaway script in `node_modules/.cache/sdd-agent-logs/probe/` (inside the repo so `octokit`
resolves; gitignored), run with `node --env-file=.env`: it mints an installation token for `TARGET_REPO` the way spec
3's `getPushCredentials` does (`contents: write`), never printing it, and in a fresh `git init` folder in the job's
scratch space runs, with the header in `GIT_CONFIG_COUNT/KEY_0/VALUE_0` and `GIT_TERMINAL_PROMPT=0`:
1. `git ls-remote <https url>` → lists `refs/heads/main`.
2. The same with a wrong token → refused (proves the header is sent: the sandbox may be public).
3. `git fetch --no-tags --no-write-fetch-head <url> +refs/heads/main:refs/sdd-agent/base/main` → ok.
4. `git push --dry-run <url> <sha>:refs/heads/probe/spec8-<time>` → "would create" (push auth; nothing is created);
   the same without the header → refused.
5. The texts WP17's classifier needs: a fetch of an unknown branch; a repo the token can't see.
6. While a command runs, `ps -E` style listing of its arguments holds no token; the folder's `.git/config` has no
   `extraheader`.

**Acceptance criteria:**
- [x] 1–6 as above, written into "The git probe" (the texts verbatim, the token never).
- [x] Any refusal in 1, 3 or 4 → the fallback (`GIT_ASKPASS`) is chosen and T1 amends WGW6 before T4. (No refusal: no
  fallback.)

**Verification:** the script's output. **Dependencies:** this plan's approval. **Files:** none in the repo.
**Scope:** XS.

- [x] **Task 1: This plan's fixes in the spec and the overview; the issue for A4** (done 2026-11-29: A4 is sandbox
  #90, run 1 stopped at `workspace` on its Plan's `/approve`)

**Description:** Write "Fixes to the spec with no choice" and the confirmed WP1–WP3 lines into the spec (and the
overview where it repeats them: §3's row notes, §6's `WebhookEvent`), each marked "2026-11-29, plan", and a status note
naming this plan. Then find A4's issue (read-only: `npm run db:runs`, `gh issue view`): a sandbox issue whose run
stopped at `workspace` (`step-not-built`) with today's code; if none is left, I make one with today's code before T13
(your OK for `gh`: a `code-only` issue, "Ready to code", `/approve`).

**Acceptance criteria:**
- [x] Every fix is in the spec, each marked "2026-11-29, plan"; the spec's status line names this plan.
- [x] A4's issue is named in Checkpoint 4 (number, run, stop).

**Verification:** `git diff docs/specs` shows only those lines. **Dependencies:** T0. **Files:** the spec, the
overview. **Scope:** XS.

### Phase 1: Settings, tables, the git runner (nothing changes on GitHub)

- [x] **Task 2: The configuration and the test fixture** (done 2026-11-29: the six variables; the git fixture under
  the system temp folder, `sdd-agent-test-workspace/`)

**Description:** The six variables of the spec's "Configuration" in `src/config/env.schema.ts` (Zod: absolute paths;
`WORKSPACE_SETUP_COMMAND` without `;`, `|`, `&`, `<`, `>`, `$`, `` ` ``, quotes or newlines; `WORKSPACE_LEASE_SECONDS`
integer ≥ 60; `WORKSPACE_ENV_FILE` empty or absolute; `WORKSPACE_ENV_FILE_NAME` WP19), each message naming the rule;
the checks that need git or other paths wait for T7. `.env.example` with one comment line each. The fixture (WP23):
`test/global-setup.ts` builds it with isolated git (`GIT_CONFIG_GLOBAL=/dev/null`, an explicit identity), `test/test-env.ts`
names it. **Before this task you add the two required lines to
your `.env`** (table at the top).

**Acceptance criteria:**
- [x] The spec's examples are accepted (`npm ci`, `.env`, `apps/web/.env.local`, an empty env file); each invalid
  value is refused with its variable named and its value never shown (a relative path, `npm ci && echo hi`, `../x`,
  `.git/x`, `.env test`, `59`).
- [x] The rows of "Configuration" above pass; after `global-setup` the clone, the bare remote (with one commit on
  `main`) and the worktrees folder exist.

**Verification:** `npx vitest run src/config`; the four commands. **Dependencies:** T1. **Files:**
`src/config/env.schema.ts` (+ spec), `.env.example`, `test/test-env.ts`, `test/global-setup.ts`. **Scope:** S.

- [x] **Task 3: The migration** (done 2026-11-29: `20261129132341_workspace_git`; Claude migrated the dev database
  with `prisma migrate deploy` (Hugo's choice) and restarted `npm run dev`)

**Description:** One migration (`prisma/migrations/<ts>_workspace_git/`): the enum value `WAITING_WORKSPACE`;
`webhook_events.parked_at` (WP3) and the claim index `(status, parked_at, available_at, received_at)`; `workspace`
(`id` text primary key, `holder_event_id`, `holder_task_id` uuid, `taken_at`, `expires_at`; no seeded row, WP15);
`workspace_jobs` with the spec's columns ("Owned tables"; indexes `(event_id)`, `(task_id, created_at)`, `(run_id)`;
`outcome`, `cause`, `worktree`, `queued_post_state` as text). `test/db.ts` truncates both tables; `storedEvent()` in
`test/fixtures/github/payloads.ts` gains `parkedAt: null`. A small suite: the enum value and `parked_at` round-trip;
a job row's defaults.

**Acceptance criteria:**
- [x] `npm run db:migrate` applies it on the dev database; `npx prisma migrate status` is clean on both databases.
- [x] Nothing in `src` writes the new value or tables yet; every existing suite is green.

**Verification:** `npx vitest run -c vitest.integration.config.ts test/workspace-tables.integration.spec.ts`; the four
commands. **Dependencies:** T2. **Files:** `prisma/schema.prisma`, the migration, `test/db.ts`,
`test/fixtures/github/payloads.ts`, `test/workspace-tables.integration.spec.ts` (new). **Scope:** S. **`npm run dev` stopped from this task's start until
your `npm run db:migrate` at its end.**

- [x] **Task 4: The git runner, the names and the env file (no caller yet)** (done 2026-11-29: WP37's
  `core.attributesFile`; the worktree commands are an allowlist, stricter than WP31's list; each isolation test fails
  when its setting is removed)

**Description:** `src/contracts/workspace-error.ts` (WP16). `src/workspace/command-env.ts` (WGW8's two environments,
built from an allowlist, never from a copy of `process.env`). `src/workspace/git-runner.ts` (WP17: WGW5's `-c` list,
the token only through `GIT_CONFIG_COUNT`, the identity only on `commit`, `--git-dir` for the clone, `GitError`, the
classifier, WP31's allowlists). `src/workspace/branch-name.ts` (WG9, WGW16: the slug, `agent/<issue>-run-<n>[-<slug>]`, the folder name
`<issue>-run-<n>`; `check-ref-format --branch` through the runner). `src/workspace/env-file.ts` (`util.parseEnv`; values
of 8 characters or more blanked as `[REDACTED: env NAME]`, longest first, every occurrence; the ignore line, WP20; the
copy, WP29).

**Acceptance criteria:**
- [x] Unit: no variable of the bot's process reaches a command (a canary `GOOGLE_API_KEY` and `DATABASE_URL` in
  `process.env`); the token is never in `args` and appears only in `GIT_CONFIG_VALUE_0` as `basic
  base64(x-access-token:<token>)`; `SSH_AUTH_SOCK` only in the setup command's environment; the slugs (accents
  dropped, emoji only → `agent/42-run-2`, cut at the last hyphen before 40, `a..b`); the blanking (7 characters kept,
  every occurrence, the longest first); the classifier on T0's texts; each call WP31 forbids is refused before git
  runs.
- [x] Integration (the fixture, a test `HOME` with a global config setting `commit.gpgsign=true`, a credential helper
  that writes a marker file, and a failing hook in the clone): the bot's commit succeeds, unsigned, as the bot; no hook
  ran; the helper was never asked; a fetch to the hidden ref leaves no `FETCH_HEAD` and the clone's `origin/*` as they
  were; a missing ref (the local bare remote) → permanent `workspace-fetch`; `https://127.0.0.1:9/x.git` → transient.

**Verification:** `npx vitest run src/workspace`; the four commands. **Dependencies:** T0, T2. **Files:**
`src/contracts/workspace-error.ts`, `src/workspace/command-env.ts`, `git-runner.ts`, `branch-name.ts`, `env-file.ts`
(+ specs), `test/workspace-git.integration.spec.ts` (new). **Scope:** M.

### Checkpoint 1: after T2–T4

- [x] The four commands green; the dev database migrated (T3).
- [x] Your `npm run dev` starts and behaves as before (nothing calls the new code). No sandbox row.
- [x] You review and commit. (2026-11-29: Hugo committed it as `217ec6d`; ticked 2026-12-01.)

### Phase 2: The bot's git, proven on the sandbox

- [x] **Task 5: The run's worktree and the setup command (`WorkspaceService.prepare`)** (done 2026-11-29: the
  per-test fixture reset in `test/git-fixture.ts`; a program that doesn't exist gets the shell's exit code 127, "command
  not found"; checked: `npm` ends by the signal on a `SIGTERM`, so a reload is an interruption)

**Description:** `src/workspace/worktrees.service.ts`: a folder's state (none; registered but missing → its own entry
cleared with `git worktree remove <folder>`, WP36, never a global `prune`; a folder that isn't one of the clone's
worktrees; a clean worktree; a worktree with uncommitted files: `status --porcelain=v1 -z --untracked-files=all` with the
bot's ignore file, split into Changed and New); create (`worktree add --detach` at the base commit); remove (clean only,
never `--force`); the kept worktrees by name. `src/workspace/setup-command.ts` (WGW9, WP18: parse on spaces, `spawn` in
its own process group in the folder with the setup environment, 15 minutes, kills to the group, a signal the bot didn't
send → `InterruptedError` or a transient error, the record of WP34 while it runs; the tail: the last 20 lines, each cut
at 300 characters, 4,000 in all, the env values blanked). `src/contracts/interrupted-error.ts` (WP10).
`src/workspace/workspace.service.ts` `prepare(job)`: a recorded setup command of this folder still alive → killed (WP34)
→ the folder (WGW10: changed → `dirty` with its files; clean → removed and created again; not a worktree →
`WorkspaceError('workspace-folder')`) → the fetch (a fresh `getPushCredentials()`, WGW4, WGW6) → create → the env copy
→ the setup command → the check → a result (`ready`, `dirty`, `setup-failed`, `setup-changed`) with the base commit and
the three timings. `WorkspaceGitModule` (WP21), not yet in `AppModule`. From this task on, `resetDatabase()` also resets
the git fixture (WP23).

**Acceptance criteria:**
- [x] The worktree's life (integration, the fixture): created at the fetched commit; the env file copied and invisible
  to the bot's status; removed when clean; kept with a changed or a new file; a folder of the run's name that isn't a
  worktree → `workspace-folder`; after an `rm -rf` of the run's folder, its entry cleared and the folder created
  again, while another registered-but-missing worktree of the clone (yours) stays registered.
- [x] Your clone untouched: with uncommitted changes on a branch there, its `status`, current branch, `origin/*`,
  `FETCH_HEAD`, `.git/config` and `.git/hooks` are the same before and after `prepare` (bytes compared).
- [x] The setup command: exit code 0 → `ready`; `false` → `setup-failed`, exit 1, "(no output)" kept as an empty tail;
  a time limit (a test-only short limit) → `setup-failed`, no exit code; a command that changes a tracked file →
  `setup-changed` with its name; the tail's limits; an env value in the output blanked; the command killed from
  outside with `SIGTERM` (as a `watch` reload does) → `InterruptedError`, never `setup-failed`; with `SIGKILL` → a
  transient error; a recorded command still alive (a `sleep 30` started as if by an earlier, killed app) → its group
  killed before the folder is touched; a record whose process id now belongs to another process (a different start
  time) → nothing killed.

**Verification:** `npx vitest run src/workspace` and the new suites; the four commands. **Dependencies:** T4.
**Files:** `src/contracts/interrupted-error.ts`, `src/workspace/worktrees.service.ts`, `setup-command.ts`,
`workspace.service.ts`, `workspace-git.module.ts` (+ specs), `test/fakes/in-memory-repo-provider.ts`, `test/app.ts`
(the fake's `remoteUrl`, WP23), `test/db.ts` (the fixture reset), `test/workspace-prepare.integration.spec.ts` (new).
**Scope:** M/L (split the setup command into its own commit if it grows).

- [x] **Task 6: Commit and push as the bot** (done 2026-11-29: a refused push is `workspace-push` with GitHub's short
  reason (`fetch first`, `protected branch hook declined`), the network transient; the push scan reads the diff with
  `--no-ext-diff --no-textconv`, so a configured diff tool never hides a line)

**Description:** `WorkspaceService.commit(folder, { branch, message })`: `switch -c <branch>` when the folder has no
branch yet (WG9: the first commit creates it), `add -A` with the bot's ignore file, refuses a commit whose staged files
hold the env file's name (`WorkspaceError('workspace-env-file')`, WG6), commits with the bot's identity per command,
unsigned; returns the SHA. `push(folder, { branch, baseCommit })` (WGW7): only `agent/*` and `smoke/*`, never
`TARGET_BASE_BRANCH`, no `+` and no `--force` in what it builds; the added lines of `git diff <baseCommit>...<branch>`
scanned with spec 4's scanner and the env values → a find refuses the push naming the kinds, never a value
(`WorkspaceError('workspace-push')`); then `git push <url> <branch>:refs/heads/<branch>` with a fresh token.
`branchName(issue, run, title)` and `runCommand(folder, program, args)` on the service (spec 9's surface).

**Acceptance criteria:**
- [x] Integration (the fixture's bare remote): author and committer are `test-app[bot]` with spec 3's noreply email;
  the branch appears at the first commit; a `.gitignore` with `!.env` → the commit refused, nothing committed (**row
  E3's test**); push refused for `main`, for `feature/x`, for a diff with a test secret, for a diff holding an env
  value; an accepted push lands on the bare remote; nothing is ever forced (a non-fast-forward is refused by git and
  surfaced as an error).
- [x] `push`'s refusal message names the kinds and no value (a unit test on the message).

**Verification:** the new suite; the four commands. **Dependencies:** T5. **Files:** `src/workspace/workspace.service.ts`
(+ spec), `test/workspace-commit.integration.spec.ts` (new). **Scope:** S.

- [x] **Task 7: The startup checks** (done 2026-11-29: one git call reads every setting the checks need; the worktrees
  folder is checked before it is made, so a refused path leaves nothing behind; Hugo's `npm run dev` started with his
  `.env` and printed `workspace: git 2.50.1 · clone …/sdd-agent-sandbox (Hugoer/sdd-agent-sandbox) · worktrees
  …/sdd-agent-worktrees · kept: none`)

**Description:** `src/workspace/workspace-startup.ts` (WGW15, WP22): git 2.32 or newer; `WORKSPACE_REPO_PATH` a git
working tree, not bare, one remote is `TARGET_REPO` (HTTPS or SSH form), no rerouting setting; `WORKSPACE_WORKTREES_PATH`
outside the clone and outside any working tree, created when missing; `WORKSPACE_ENV_FILE` readable and outside both;
the ignore file written (WP20); then the startup line (git version, clone and repo, worktrees folder, kept worktrees).
`WorkspaceStartupError` in `main.ts`. `WorkspaceGitModule` joins `AppModule` (so every start runs the checks).

**Acceptance criteria:**
- [x] Each refusal (integration, a throwaway folder per case): not a git repo; a bare repo; a clone whose remotes don't
  include `TARGET_REPO`; each rerouting setting (`url.git@github.com:.insteadOf https://github.com/`, a
  `pushInsteadOf`, an `http.https://github.com/.extraheader`, `http.sslVerify false`); the worktrees folder inside the
  clone, inside another working tree; a missing env file; each message names the setting.
- [x] The fixture passes; the startup line lists a kept worktree by name, or "kept: none".

**Verification:** the new suite; the four commands; my instance on port 3101 with the test database starts with your
`.env` and prints the line. **Dependencies:** T5. **Files:** `src/workspace/workspace-startup.ts` (+ spec),
`src/workspace/workspace-git.module.ts`, `src/app.module.ts`, `src/main.ts`,
`test/workspace-startup.integration.spec.ts` (new). **Scope:** M.

- [x] **Task 8: `npm run workspace:smoke`** (done 2026-11-29: the lease service built here (see Files); the smoke reads
  your clone outside the runner with WGW8's environment and `GIT_OPTIONAL_LOCKS=0`, so `git status` never writes your index)

**Description:** `src/workspace/smoke/workspace-smoke.ts` (a Nest application context with config, Prisma,
`GitHubModule`, `SecretScanModule`, `WorkspaceGitModule`; no worker, no HTTP) and `run-workspace-smoke.ts` (the steps,
unit-tested with fakes): `--branch` parsed and refused unless `smoke/*` before git runs (WGW22); the workspace lease
taken (WP26); your clone's status, branch, `origin/*`, `.git/config` and hooks recorded; fetch, worktree `smoke-<time>`,
one file, commit as the bot on `smoke/workspace-<time>`, push with a fresh token; checks: no `extraheader` in the clone
or the worktree, the clone unchanged, `git config --global user.name` unchanged; the worktree removed; the lease
released; the commit URL and the two delete commands printed (never run). `package.json` script.

**Acceptance criteria:**
- [x] The unit test: the `PASS` lines in order; `--branch main` and `--branch feature/x` refused with no git call; a
  live job holding the workspace → refused.
- [x] The smoke's code never calls `git branch -D`, `push --delete` or `--force` (a unit test on the runner's calls).

**Verification:** `npx vitest run src/workspace/smoke`; the four commands. **Dependencies:** T6, T7. **Files:**
`src/workspace/smoke/workspace-smoke.ts`, `run-workspace-smoke.ts` (+ spec), `package.json`. **Scope:** S.
2026-11-29 (build, Hugo's choice): the smoke takes the workspace lease, so `src/workspace/workspace-lease.service.ts`
(claim, renew, release, `hold()`; WP15's "free") is built here, with `test/workspace-lease.integration.spec.ts`, not in
T13; T13 uses it.

### Checkpoint 2: after T5–T8

- [x] The four commands green. **E3** ticked (T6's test).
- [x] **Sandbox, in this order** (my instance on port 3101 with the test database, so your `npm run dev` stays up; your
  OK for touching your clone's `.git/config` in S7, with a backup): 2026-11-29: S4, S1–S3, S5, S6, M1 and M2 passed
  (the spec's matrix has what each printed); S7 passed too, run by Claude with Hugo's OK (the paste-ready block had
  left no trace): refused naming the setting, the copy put back byte for byte.
  1. **S4:** `WORKSPACE_WORKTREES_PATH` pointing at a folder that doesn't exist → created; the startup line names it,
     "kept: none".
  2. **S1, S2, S3, S5, S6:** one start per bad value (a plain folder; this bot repo; the worktrees folder inside the
     sandbox clone, then inside this repo; `npm ci && echo hi`; a missing env file, then `WORKSPACE_ENV_FILE_NAME=../x`
     (refused by T2's schema)) → each refused with one line naming the setting.
  3. **S7:** `cp .git/config` aside (and `shasum` it), add `url.git@github.com:.insteadOf https://github.com/` → refused,
     naming the setting; the copy put back, `shasum` equal.
  4. **M1** (you stop `npm run dev` for the build): `npm run workspace:smoke` → every line `PASS`; on GitHub the branch
     `smoke/workspace-<time>` with one commit by the App (its avatar); your clone's status, branch and `origin/main`
     the same; the smoke's folder gone; your global `user.name` unchanged. The branch is deleted at the end of the
     build (T20, your OK).
  5. **M2:** `npm run workspace:smoke -- --branch main` → refused before git runs; `git ls-remote` shows `main`
     unchanged.
- [x] You review and commit; you may restart `npm run dev`. (2026-11-29: Hugo reviewed; Claude committed at his request.)

### Phase 3: The router and the coding worker, with no workspace handler yet (nothing changes on GitHub)

- [x] **Task 9: `decide()` and the stop causes** (done 2026-11-29: `WORK_RESULT_STOPS` keys `WS_SETUP_FAILED` and
  `WS_SETUP_CHANGED` by cause; on a turn a stopped run parks before the closed check, so a closed issue with a stopped
  run parks too)

**Description:** Pure code. `StepOutcome`: `WS_QUEUED` (was `WS_BUSY`), `WS_DIRTY { body }` (retryable),
`WS_SETUP_FAILED { cause: 'workspace-setup' | 'workspace-setup-changed'; body }` (retryable), `WS_CLAIMED`.
`RouterState.workspaceTurn`. With `workspaceTurn` and an `APPROVE`, before the closed check: no current run → `ignore
('run-ended')` (row 39; a newer run's event is stale before `decide()`, R1); the run stopped → a new action `park` (row
40); the issue closed → a failure stop at `workspace`, cause `issue-closed`, retryable, WGW13's message (row 38).
`executing` + `APPROVE` + `done` → `ready-for-dev` first, then the claim (row 37, WP8); any other verdict → row 36.
`WORK_RESULT_STOPS` gains `retryable` per outcome (`WS_DIRTY`, `WS_SETUP_FAILED`, `WS_SETUP_CHANGED` true; the rest
false) and the two setup causes with their reasons; `workResultStop` reads it. `RouterIgnoreReason` gains `run-ended`.
`stopCauseOf()` maps `WorkspaceError` (its code and message) before `StepConfigError`. The router compiles unchanged
in behavior: `stateOf()` sets `workspaceTurn: false`, `act()` gets a `park` case that throws until T11 (review).

**Acceptance criteria:**
- [x] One named test per row: 21 (`WS_QUEUED` → `wait-workspace`), 22 and 41 (retryable work-result stops), 37 (the
  last approval's `/approve` in `executing` → `ready-for-dev` + claim; another verdict → row 36), 38, 39, 40 (only with
  `workspaceTurn`; without it an `APPROVE` on a closed issue still gets RL19's reply, one with no run row 5's), and
  `/retry` accepted after a `WS_DIRTY` or `WS_SETUP_FAILED` stop.
- [x] The rows of "`decide()`" above pass.

**Verification:** `npx vitest run src/workflow`; the four commands. **Dependencies:** T4 (the error class). **Files:**
`src/workflow/decide.ts` (+ spec), `src/workflow/stop-cause.ts` (+ spec), `src/workflow/router.service.ts` (two
lines). **Scope:** S.

- [x] **Task 10: A final failure's stop inside the job (WGW25)** (done 2026-11-29: the hook that can't claim the lease now
  logs "did nothing more" as a warning, not an error; an `InterruptedError` in the normal worker retries with the last
  backoff, 30 s; removing the in-job stop makes the suite's first test fail)

**Description:** `src/events/failure-rule.ts`: `MAX_ATTEMPTS`, `BACKOFF_MS`, `isFinalFailure(error, attempts)` (spec 3
and 4's rule, moved from `events.worker.ts` unchanged, plus: an `InterruptedError` is never final, review); the worker
uses it. In `RouterService.route()`'s catch, inside the lease: a marked error that is final → `stopOnFailure()` there,
then the sign taken down (WP35), each step's own error logged, never hiding the original, then rethrown; the failure
hook still runs and finds the run already stopped (one log line), and keeps intake's failures and, as a backup, spec
13's sign.

**Acceptance criteria:**
- [x] Integration: a permanent error in a handler while another event of the issue is due → the stop comment and
  `needs-human` are written before the lease is released, and `bot: working` is off (a spy makes the hook's own claim
  fail: both are there anyway); a transient error on attempts 1 and 2 stops nothing; the third stops once; an
  `InterruptedError` on the third attempt stops nothing; a `/retry`'s and a stale event's failures stop nothing (RL13,
  P2).
- [x] `test/worker.integration.spec.ts` unchanged and green.

**Verification:** `npx vitest run src/events`, the router suites; the four commands. **Dependencies:** T9. **Files:**
`src/events/failure-rule.ts` (+ spec), `src/events/events.worker.ts`, `src/workflow/router.service.ts`,
`test/router-failure.integration.spec.ts` (new). **Scope:** S. **Dependencies:** also T5 (`InterruptedError`).

- [x] **Task 11: The hand-off's plumbing: `workspaceTurn`, the results, the normal worker, the gate** (done
  2026-11-29: row 38 needed no router code, the existing `stop` case takes a failure-kind stop; `startApp({ workspace })`
  registers a scripted handler until T13)

**Description:** `StepContext.workspaceTurn` (and `CancelContext`'s `Omit`); `route(event, input, pass)`, the job
carries `workspaceTurn` into `decide()`'s state and every `StepContext`; `approvalOf()` asks the gate in `executing`
too, keeps only `done` there and passes null for any other verdict, and the gate answers there without throwing (WP8);
`wait-workspace` → `{ status: 'WAITING_WORKSPACE' }`, `park` → `EventsService.park(eventId)` (sets `parked_at`, inside
the pass, WP3), then `{ status: 'WAITING_WORKSPACE', parked: true }`, and `route()` takes the sign down only for an
event finished for good (not for these); row 38's stop through `NeedsHumanService.stop`. `ProcessResult`, `EventProcessor.process(event, pass?)`
(WP9); `WorkflowEventProcessor` passes `pass` on and, on a turn, reads the input with `IntakeService.reread(event)`
(WP2: intake's payload rules, no GitHub call; an event it wouldn't accept → `IGNORED` with intake's reason). The normal
worker writes `WAITING_WORKSPACE` (WP9).

**Acceptance criteria:**
- [x] Integration with a scripted `workspace` handler (`startApp({ workspace: scripted })`): `WS_QUEUED` → the event
  `WAITING_WORKSPACE`, `attempts` 0, no `processed_at`, no sign change, the handler saw `workspaceTurn: false`; in
  `executing`, the last approval's `/approve` (re-queued by `/retry` of a scripted stop) → `ready-for-dev`, then the
  claim, NO "has nothing to approve" reply; another `/approve` there → row 36's reply, word for word as today
  (`test/documents-replies.integration.spec.ts:213–232` green).
- [x] `IntakeService.reread`: a stored `/approve` → its input with no `getAccessLevel` call; a payload intake would
  ignore → that reason.
- [x] The rows of "The router's types" and "The gate" above pass.

**Verification:** `npx vitest run src/workflow src/intake src/documents`, the router suites; the four commands.
**Dependencies:** T3, T9, T10. **Files:** `src/workflow/step-handler.registry.ts`, `router.service.ts`,
`workflow-event.processor.ts` (+ spec), `src/events/event-processor.ts`, `src/events/events.worker.ts`,
`src/intake/intake.service.ts` (+ spec), `src/documents/approval-check.ts` (+ spec), `test/app.ts` (the `workspace`
option: until T13 no module provides a `workspace` handler, so a scripted one is registered with the registry directly;
T13 switches the option to override `WorkspaceHandler`, the suites' usage unchanged),
`test/router-workspace.integration.spec.ts` (new). **Scope:** M (small edits in many files).

- [x] **Task 12: The coding worker's loop** (done 2026-11-30: a coding pass's failures take the normal worker's
  `fail()`, so a provider's `retryAfterSeconds` counts there too; a shutdown that begins during a claim puts the event
  back before `take()`; a hand-off inside a turn fails like an error; `startApp({ codingHooks })` registers the hooks
  with the worker directly until T13)

**Description:** `src/events/coding-job-hooks.ts` (WP10); `EventsWorker.registerCodingHooks()`; the coding loop
(WP11, WP12): `drainCodingOnce()` claims the oldest due `WAITING_WORKSPACE` row with `parked_at` null, `take()`,
`process(event, { workspaceTurn: true })`, the results, `finish()` in `finally`; its timer chain starts after the
recovery hook, as the normal one; the head of the queue is the oldest `WAITING_WORKSPACE` row not parked, and while it
isn't due yet (a short wait) the drain takes nothing (WP32). The crash reset (WP1): `interrupted()`'s
event back to `WAITING_WORKSPACE` only while it is `PROCESSING`, every other `PROCESSING` row `PENDING`. The shutdown
(WGW27, WP1): stop claiming, `abort()`, await the current pass, which ends with an `InterruptedError` → its event back
to `WAITING_WORKSPACE` (the attempt taken back), `finish(back)`. The startup line (WP30). The startup sweep counts
`WAITING_WORKSPACE` as unfinished (WGW21; moved here from T17, review).

**Acceptance criteria:**
- [x] Unit (stub database, stub hooks): the order reset → recovery hook → both loops' first claims; no hooks → no
  coding claim and the line `coding worker: none registered`; a refused `take` → the row back unchanged and the drain
  ends.
- [x] Integration (a scripted processor and scripted hooks): oldest `received_at` first, a parked row skipped; an older
  row not yet due holds the queue (a younger due row isn't taken until the older one ran, WP32); `DONE`/`IGNORED` final; `WAIT` → back after the delay, attempt taken back; parked → `parked_at` set;
  transient → back with 5 s, then 30 s, the third `FAILED` with the failure hook; an `InterruptedError` → back now,
  never `FAILED`; `finish` once per pass with the right `end`; the processor saw `workspaceTurn: true`; the reset sends
  the hooks' holder back to `WAITING_WORKSPACE` only while `PROCESSING` (a `DONE` holder stays `DONE`) and the rest to
  `PENDING`; with the polling loop, a shutdown during a pass that waits on `abort()` ends within a second and leaves the
  row `WAITING_WORKSPACE`.
- [x] `src/events/events.worker.spec.ts` and `test/worker.integration.spec.ts` unchanged and green (the spec's tests as
  they were, a new `describe` beside them); the rows of "The
  sweep" above pass.

**Verification:** `npx vitest run src/events`, `test/worker*.integration.spec.ts`; the four commands. **Dependencies:**
T11. **Files:** `src/events/coding-job-hooks.ts` (new), `src/events/events.worker.ts` (+ spec),
`src/workflow/startup-sweep.service.ts`, `test/bot-feedback-recovery.integration.spec.ts`, `test/app.ts` (a
`codingHooks` option: registered with the worker directly until T13, then overriding `WorkspaceJobHooks`; the suites'
usage unchanged), `test/coding-worker.integration.spec.ts` (new). **Scope:** M.

### Checkpoint 3: after T9–T12

- [x] The four commands green. (2026-11-30: 2026 unit, 558 integration.)
- [x] Your `npm run dev` behaves as before (the last `/approve` stops at `workspace`; the log has `coding worker:
  none registered`). No sandbox row. (2026-11-30: your dev app reloaded on the final code with that line and a clean
  sweep; the stop at `workspace` shown by the integration suites, e.g. `documents-plan`'s `code-only` test.)
- [x] You review and commit. (2026-11-30: Claude committed at Hugo's request; Hugo chose `LC_ALL=C` for the bot's
  own git, T13's first step.)

### Phase 4: One coding job on the sandbox

- [x] **Task 13: The workspace job: the lease, the rows, the handler, the hooks** (done 2026-11-30: first `LC_ALL=C`
  in `gitEnv()`, Hugo's choice at Checkpoint 3, noted in WGW8; `CodingPass` holds the pass's row and the handler's
  record; a result other than `ready` throws until T14; `startApp({ env })` gives one app its own settings; the
  handler, the store and the hooks are tested through the suite, `jobEnding()` by unit tests)

**Description:** `src/workspace/workspace-lease.service.ts` (WGW3, WP15: claim, renew every third of
`WORKSPACE_LEASE_SECONDS`, release; "held by a live job"; 2026-11-29: built in T8 for the smoke, here only used by the
hooks). `src/workspace/workspace-jobs.store.ts` (the only writer of
`workspace_jobs`, WP14; every end write `WHERE ended_at IS NULL`). `src/workspace/workspace.handler.ts` `claim`:
without `workspaceTurn` → continue the event's open row when it never took the workspace, else a new row (WGW17, WP13),
`WS_QUEUED` (the queued comment comes in T16); with it → `working()` (WG8),
`started_at` (first pass) and `#2 run 1: took the workspace after …` (or "right away"), `prepare()` (its lines `#2 run
1: fetched main at 1a2b3c4 (0.8 s)` and `#2 run 1: worktree 2-run-1 ready (setup 23 s)`), its timings and base commit
on the row, the pass record (WP13) → `WS_CLAIMED`. `src/workspace/workspace-job.hooks.ts`: `take`, `finish`
(`jobEnding()`, the run's folder removed when clean or kept, the log lines, the lease released), `abort`,
`interrupted`. `WorkspaceModule` (WP21) registers the handler and the hooks; `AppModule` imports it after
`DocumentsModule`.

**Acceptance criteria:**
- [x] Integration (`test/workspace-job.integration.spec.ts`, `workspace: 'real'`, the fixture): a `code-only`
  `/approve` → the normal drain: `WAITING_WORKSPACE`, one open row (`created_at`, no `queued_at`), NO 🚀 → the coding
  drain: 🚀 on the `/approve` and `bot: working`, the folder at the fetched commit, `executing`, then spec 5's `code`
  stop (`step-not-built`), the label off, the folder removed, the row `ready`, `removed`, `base_commit` = the bare
  remote's `main`, `ended_at` set; the developer's clone untouched (T5's comparison).
- [x] `/retry` → 🚀 on the `/retry`, a new row, the same stop as a new comment, NO "has nothing to approve" reply, the
  run not left in `executing` (A2's test); the same `/retry` delivered while the coding drain is still inside
  `finish` (a spy holds it) → a new row, the old one ended by its own pass, NO queued comment on the same issue
  (review); the `executing` label failing once → back in the queue, row 37 at the next turn, the same stop, one row
  (row 37's test).
- [x] Two workers: a Grill answer on another issue is processed while a job's setup command (`sleep 2`) runs.
- [x] `jobEnding()` unit-tested for every outcome of WP13.

**Verification:** the new suite; the four commands. **Dependencies:** T8, T12. **Files:**
`src/workspace/workspace-lease.service.ts`, `workspace-jobs.store.ts`, `workspace.handler.ts`, `workspace-job.hooks.ts`,
`workspace.module.ts` (+ specs), `src/app.module.ts`, `test/workspace-job.integration.spec.ts` (new). **Scope:** M/L
(five new files, each small).

- [x] **Task 14: The preparation's stops and the job's end** (done 2026-11-30: the `workspace-setup-changed` bullet also
  says to remove the kept folder, or its `/retry` would find the folder dirty; a fresh checkout that shows changes
  with no setup command (a repo's `.gitattributes`) gets its own wording; the crash during the setup command is
  simulated by the rows, the lease and the folder a crashed pass leaves, then the startup reset)

**Description:** `src/workspace/workspace-comments.ts`: the `WS_DIRTY` body (WG3: the folder by name, Changed/New, at
most 20 then "and N more", WP5) and the `WS_SETUP_FAILED` bodies (WGW9: the command, the exit code or the time-out
sentence, the folder by name, the last lines in a fence longer than any backtick run in them, "(no output)",
`workspace-setup-changed` with up to five files; WGW20: the worktrees folder → `<WORKSPACE_WORKTREES_PATH>` first, then
the home folder → `~`; the env values blanked, then spec 4's scanner). The handler returns `WS_DIRTY`/`WS_SETUP_FAILED`
from `prepare()`'s results and records `setup_command`, `setup_exit_code`, `setup_output` (the full paths), `env_file`;
the app log gets the same tail (blanked and scanned, full paths), never the raw output; `WorkspaceError` for the folder
and the fetch (WP6). The crash and shutdown paths end to end.

**Acceptance criteria:**
- [x] Unit: each body (20 files + "and N more"; the fence with a ```` ``` ```` inside the output; `~` and
  `<WORKSPACE_WORKTREES_PATH>`; an env value; "(no output)"; "didn't finish within 15 minutes"); the last line of each
  body is the `/retry` bullet and spec 5 adds the restart bullet (one stop comment, no line twice).
- [x] Integration: a file left in the run's folder (a simulated crash) → the `WS_DIRTY` stop, folder kept, row
  `dirty`/`kept`; `/retry` without cleaning → the same stop as a new comment; cleaned, `/retry` → created again from a
  fresh fetch, the `code` stop; a folder that isn't a worktree → `workspace-folder` at once (one attempt); an unknown
  base branch (`TARGET_BASE_BRANCH` of a test app) → `workspace-fetch` at once; an unreachable remote → retried, then
  row 28's `provider-error` stop (an unknown base branch: a test app whose `TARGET_BASE_BRANCH` has `workflow.json`
  seeded on the fake, but no such branch on the bare remote); setup `false` → `workspace-setup`, folder removed; setup changing a tracked file →
  `workspace-setup-changed`, kept; the env file copied, `?? .env` in a plain status, the folder still counted clean and
  removed, its value blanked in the comment, `setup_output` and the log and absent from every table; a crash between the
  coding worker's claim and its take → the normal worker hands the event back, never prepares (WGW3); a crash during
  the setup command → the event back in the queue, its open row continued, no second row (WP1); a shutdown during
  `sleep 30` → the command gone within a second, the event `WAITING_WORKSPACE` (WGW27); the setup command killed with
  `SIGTERM` from outside the app (a `watch` reload) → no stop comment, the event back in the queue, the next pass
  runs it again (review).

**Verification:** `npx vitest run src/workspace`, the new suites; the four commands. **Dependencies:** T13. **Files:**
`src/workspace/workspace-comments.ts` (+ spec), `workspace.handler.ts`, `workspace.service.ts`,
`test/workspace-stops.integration.spec.ts` (new). **Scope:** M.

- [x] **Task 15: The earlier suites move to the `code` stop** (done 2026-11-30: 14 tests in the four named suites, no
  other suite changed; `readyWithoutStop` needed no code change: the tests that use it pass, their last `/approve`
  now waiting in the coding queue, so only its comment changed)

**Description:** `startApp`'s `workspace` default becomes `'real'`; `deliverAndCode()` in `test/router-helpers.ts`;
the rows of "The `workspace` stop moves to `code`" above, each with its new expectation.

**Acceptance criteria:**
- [x] Every row listed there passes with its new expectation; no other suite changes.
- [x] `grep -rn "stopStep: 'workspace'" test/` finds only T14's workspace stops.

**Verification:** the four commands. **Dependencies:** T14. **Files:** `test/app.ts`, `test/router-helpers.ts`, the
four suites. **Scope:** M (mechanical).

### Checkpoint 4: after T13–T15

- [x] The four commands green. (2026-11-30: 2046 unit, 574 integration.)
- [x] **Sandbox (your OK for `gh` on the sandbox: issues, labels, comments, close/reopen; for writing a test env file
  in `~/.config/sdd-agent/`; and, in step 12, for `git worktree remove --force` of a folder the bot kept).** You stop
  `npm run dev` (the tunnel stays); I run my instance on 3000 with the dev database (`NO_COLOR=1`, a fresh log per
  start in `node_modules/.cache/sdd-agent-logs/`, `caffeinate -s -i -w <pid>`), `WORKSPACE_SETUP_COMMAND=npm ci`
  unless a step says otherwise. In this order:
  1. **You** (paste-ready block): in your clone, `git switch -c wip` and one uncommitted change. I record its `git
     status --short`, branch, `origin/main`, `worktree list`, and `shasum` of `.git/config` and `.git/hooks/*` (I4).
  2. **A1:** I open `#A` (`workflow: code-only`) → "Ready to code" → `/approve` → within seconds 🚀 and `bot: working`;
     `A-run-1` appears, `npm ci` runs there; `status: executing`; the `code` stop; `bot: working` off; `A-run-1` gone;
     no `agent/` branch in `git branch`; no queued comment; your clone the same; the job row as the row says.
  3. **A2:** `/retry` on `#A` → 🚀 on it; a new job row; the same stop as a new comment; NO "has nothing to approve".
  4. **A3:** `#B` (`grill: skip`, `workflow: spec-code`) → Spec v1 (one model call) → `/approve` → `ready-for-dev`, the
     job; while `npm ci` runs I read `git -C <folder> rev-parse HEAD` = the log's "fetched main at …" = the row's
     `base_commit`; then the `code` stop.
  5. **A4:** T1's issue, sandbox #90 ("Add a `--dry-run` flag to the seed script", `workflow: full-sdd` + `grill:
     skip`): run 1 stopped at `workspace` (`step-not-built`, retryable) on the Plan's `/approve` of 2026-11-26 23:39,
     status before the stop `ready-for-dev`; `/retry` → the job, then the `code` stop.
  6. **C1:** restart with `WORKSPACE_SETUP_COMMAND=false` → `/retry` on `#A` → "… the setup command `false` failed
     (exit code 1) … (no output)", the `/retry` and restart lines, `workspace-setup`; `A-run-1` removed. Restart with
     `npm ci`, `/retry` → the `code` stop.
  7. **C4:** `printenv GOOGLE_API_KEY` → `/retry` → "failed (exit code 1)", "(no output)".
  8. **C2:** `npm ci --registry https://registry.invalid` → `/retry` → npm's last lines in a code block; `~`, never
     `/Users/891944`; nothing in the block a link or a mention.
  9. **E1:** I write `~/.config/sdd-agent/spec8-matrix.env` (`SANDBOX_TEST_SECRET=spec8-check-0001`), restart with
     `WORKSPACE_ENV_FILE` set and `cat .env missing-file` → `/retry` → "failed (exit code 1)"; the comment, the row's
     output and the log show `SANDBOX_TEST_SECRET=[REDACTED: env SANDBOX_TEST_SECRET]`; `spec8-check-0001` in none
     of: `#A`'s comments (`gh`), the log, a dump of `workspace_jobs` and `webhook_events`.
  10. **E2 (slow):** the same env file, `sleep 60` → `/retry` → during the minute a plain `git status --short` in
      `A-run-1` shows `?? .env`; the job counts it clean, the `code` stop, the folder (and the copy) removed.
  11. **C3:** no env file, `npm version patch --no-git-tag-version` → `/retry` → `workspace-setup-changed` naming
      `package.json` and `package-lock.json`; `A-run-1` kept, the row `failed`/`kept`.
  12. I remove `A-run-1` (`git -C <clone> worktree remove --force`, your OK) and restart with `npm ci`.
  13. **L1 (slow):** `#G` (`code-only`) → "Ready to code"; restart with `sleep 60`; `/approve` → during the minute
      `kill -9`; I put `scratch.txt` into `G-run-1`; start again → the startup line lists `G-run-1` as kept; the WG3
      comment on `#G` naming `G-run-1` and "New: `scratch.txt`"; the folder kept; the row `dirty`/`kept`.
  14. **L3:** `#H` (`code-only`) → `/approve` → its job runs in `H-run-1` (not blocked by `G-run-1`), the `code` stop.
  15. **L2:** `/retry` on `#G` without cleaning → the same stop as a new comment; I delete `scratch.txt`; `/retry` →
      `G-run-1` created again from `main`, the `code` stop.
  16. **You** (paste-ready block): back to `main` in your clone, your `wip` change as you like. I compare step 1's
      records: the same `.git/config` and hooks (I4's first half).
  Stop my instance.
  (2026-12-01: all 16 steps passed; `#A` = sandbox #101, `#B` #102, `#G` #103, `#H` #104, A4 on #90; steps 1 and 16
  run by Claude in Hugo's clone (his "2A"), the clone back on `main`, clean, `wip` deleted; C2 needed
  `--prefer-online`: with a warm npm cache, `npm ci --registry https://registry.invalid` installs without asking the
  registry; each row's result is in the spec's matrix. The throwaway issues stay open for the review.)
- [x] You review and commit. (2026-12-01: Claude committed at Hugo's request; the throwaway issues stay open.)

### Phase 5: The queue

- [x] **Task 16: The queued comment** (done 2026-12-01: the `/retry` form with no job running yet ends with "This
  issue's code starts by itself, …" alone, since "after the approvals ahead of it" already counts them; the way back
  after a crash is tested as the restart leaves it, the event `PENDING` and the new app's coding worker holding
  another approval)

**Description:** The hand-off (WG2, WGW14, WP4, WP24, WP28): when it has to wait (WP24: a live holder that isn't this
event, a coding pass between its claim and its take, or older approvals not parked), and the row has no queued comment
yet → Tx1 (the body, `queued_at`, `waited_for_run_id`, `waited_for`,
`ahead`, `PENDING_POST`), the post with its marker (searched first), Tx2 (`POSTED`, the comment id); a row in
`PENDING_POST` completes its post; `POSTED` → nothing. The log line `#2 run 1: queued behind #1 run 2 (1 ahead)`. The
forms in `workspace-comments.ts`.

**Acceptance criteria:**
- [x] Unit: every form of WP4 (none ahead, 1 and 2 ahead, no holder named, no job yet, the three `/retry` forms, no
  link).
- [x] Integration: two approvals with a job running (`sleep 2`) → one comment on the second naming the first; three →
  the third says "1 more approval is ahead"; the jobs start in received order, never two at once (their rows'
  `started_at`/`ended_at`); a second `/approve` while waiting → spec 7's "already approved", no second comment; a crash
  between Tx1 and the post → the retried hand-off posts it once (marker); the event's way back after a crash posts a
  comment only if it had none; an approval that didn't wait → no comment; a hand-off while the coding worker holds
  another approval between its claim and its take → a comment naming that one; an older approval in a short wait
  (its issue busy) → a younger one handed off meanwhile waits behind it and gets its comment (WP32).

**Verification:** the new suite; the four commands. **Dependencies:** T15. **Files:** `src/workspace/workspace.handler.ts`,
`workspace-comments.ts` (+ spec), `workspace-jobs.store.ts`, `test/workspace-queue.integration.spec.ts` (new).
**Scope:** M.

- [x] **Task 17: A run that ends, closes or stops while its approval waits** (done 2026-12-01: `/retry` releases the
  parked approvals before its re-queue, so the rollback test proves both undone; the cancel hook's line reads the
  approvals the run's end dropped (their `processed_at` is the run's `ended_at`: one transaction), so it is the same
  on every call; "a `/retry` written before the stop" is spec 5's received-before rule, RLW3)

**Description:** `EventsService.dropWaiting(externalRef, tx)` (the issue's `WAITING_WORKSPACE` rows → `IGNORED`
`run-ended`, `processed_at`, `working_ended_at` when it started working) and `releaseParked(externalRef, tx)`
(`parked_at` cleared on the issue's events whatever their status, `available_at` now for the waiting ones, WP3);
`RunService.endIn` calls the first, `acceptRetry` the second, each in its transaction (WGW12, WG12). The workspace
handler's `onCancel` (WP25): ends those rows `dropped`, returns "Its approval was waiting for the workspace and no
longer counts." (the same on a later call). The cancel's job takes a dropped event's sign down (WP7).

**Acceptance criteria:**
- [x] Integration: the lane label removed while the approval waits → the run-ended comment with the line, the event
  `IGNORED` `run-ended` in the same transaction as the run's end, the row `dropped`, the coding drain never starts it;
  a restart (lane swap) → the same, the new run's start after it; a cancel while the coding worker holds the event
  before its router call → silent, row `dropped` (row 39); the issue closed while waiting → at its turn the
  `issue-closed` stop with `/retry`; reopen, `/retry` → the job runs; the run stopped by another event's failure while
  waiting → at its turn parked, nothing posted, the row open; `/retry` → the failed event again and the approval's job
  follows; a `/retry` processed between the router's park and the coding worker's status write (a spy holds the
  write) → the approval isn't left parked (review); a restart drops a parked approval; a `/retry` refused (written
  before the stop) releases nothing.
- [x] The rows of "`/retry` and the cancel" above pass.

**Verification:** the new suite, `test/workflow-tables.integration.spec.ts`; the four commands. **Dependencies:** T16.
**Files:** `src/events/events.service.ts`, `src/workflow/run.service.ts`, `src/workflow/router.service.ts`,
`src/workspace/workspace.handler.ts`, `test/workspace-run-end.integration.spec.ts` (new). **Scope:** M.

### Checkpoint 5: after T16–T17

- [x] The four commands green. (2026-12-01: 2053 unit, 590 integration.)
- [x] **Sandbox (your OK for `gh` on the sandbox)**, my instance on 3000 with `WORKSPACE_SETUP_COMMAND=sleep 180` (the
  slow rows; review: 60 s leaves no room for Q3's model call and Q4's replies inside one wait), in this order:
  1. I open `#F` (`workflow: full-sdd`) and wait for its first Grill question (one model call); I open `#C`, `#D`, `#E`
     (`workflow: code-only`) and wait for "Ready to code" on each.
  2. **Q1, Q2:** `/approve` on `#C`, `#D`, `#E` within 10 s → `#D` gets one comment (WP4 a, naming `#C`), `#E` one
     ("1 more approval is ahead of this one"); `#C`'s timeline shows the mention; `#D` and `#E` keep `ready-for-dev`
     with NO 🚀; the log's two lines for `#D`.
  3. **Q4** (while `#D` waits, before Q3: the normal worker answers one event at a time, and `#F`'s model call would
     hold these behind it): `/approve` again on `#D` → one "already approved"; `/refresh` on `#D` → "has nothing to
     refresh: a `code-only` run has no Spec or Plan …"; no second queued comment.
  4. **Q3** (while `#C` runs): I answer `#F`'s question → its next step is posted before `#C`'s job ends.
  5. `#C` ends → `#D` gets 🚀 and `bot: working` within seconds (Q1's end); `#D`'s row as the row says.
  6. **Q6** (while `#D` runs, `#E` waits): I close `#E` → at its turn the `issue-closed` stop; I reopen it, `/retry` →
     its job, the `code` stop. **Q2's end:** the three jobs started in order, never two at once.
  7. **Q5:** `/retry` on `#C` → its job runs; `/retry` on `#D` → it waits (WP4 e: "⏳ Run 1 continues after the bot's
     current coding job (#C) …"); I remove `#D`'s `workflow: code-only` → the run-ended comment with the line; `#D`'s
     event `IGNORED` `run-ended` at once, its row `dropped`; `#C` ends and `#D` never starts.
  8. **Q7:** `/retry` on `#C` again → its job runs; `/retry` on `#E` → it waits (one queued comment); `kill -9` → start
     again → `#C`'s approval back first (WP1), then `#E`'s, still `WAITING_WORKSPACE` meanwhile; NO second queued
     comment on `#E`.
  Stop my instance.
  (2026-12-01: all 8 steps passed; `#F` = sandbox #105; `gh issue comment` failed twice with a GitHub GraphQL error,
  so `#E`'s `/approve` went first and the roles became `#C` = #108, `#D` = #106, `#E` = #107, with every later comment
  posted over REST; GitHub delivered one `/approve` webhook 12 s late, after two later comments; each row's result is
  in the spec's matrix, and I4 is complete. The throwaway issues stay open.)
- [x] You review and commit. (2026-12-01: Hugo reviewed the code; Claude committed at his request.)

### Phase 6: Invariants, docs, the rest of the matrix

- [ ] **Task 18: The invariant scripts**

**Description:** `scripts/workspace-git-invariants.mjs <issues>` (WGW23, read-only, `gh` with your login and the dev
database, as spec 13's): 1 the given issues' started jobs never overlap (any job overlapping them counts); 2 every job
that waited (`queued_at`) has exactly one queued comment (its marker) and no other job has one; 3 every ended job's
folder matches its row (`removed`: gone; `kept`: there, with changes, except a `dropped` row's, WP25); 4 no
`extraheader` in the clone or any kept worktree; 5 no parked approval while its run is running. The pure checks
exported for `scripts/workspace-git-invariants.spec.mjs`. Spec 13's invariant 3 and spec 7's invariant 8 (WP27).

**Acceptance criteria:**
- [ ] Each check fails on a fixture built to break it (an overlapping `ended_at`, two queued comments, a `removed`
  folder still there, an `extraheader`, a parked row on a running run); each older script's new case passes and a
  fixture that breaks it fails.
- [ ] Run on Checkpoints 4–5's issues: every check `PASS`.

**Verification:** `npm test` (the `.spec.mjs` files); the scripts on the dev data. **Dependencies:** T17. **Files:**
`scripts/workspace-git-invariants.mjs` (+ `.spec.mjs`), `scripts/bot-feedback-invariants.mjs` (+ `.spec.mjs`),
`scripts/spec-plan-approvals-invariants.mjs` (+ `.spec.mjs`). **Scope:** M.

- [ ] **Task 19: The docs**

**Description:** `docs/guides/setup-github-agent-local.md`: a "Workspace" section (the spec's "Setup &
configuration": the worktrees folder, the six variables, `db:migrate`, the env file with test values only, what the
bot keeps and removes (WG4's table), removing a kept folder, the bot never deletes branches, the setup command runs
with your own npm and git settings (WG13), `npm run workspace:smoke` and deleting its branch, the jobs query); the
four `workspace` stop paragraphs → the `code` stop; the commands list. `README.md`, `AGENTS.md` (State: spec 8
built), the overview's §1 row 8 note.

**Acceptance criteria:**
- [ ] Every rows of "Docs" above is updated; no doc still says the last `/approve` stops at `workspace`.
- [ ] The guide's commands are the ones the build used.

**Verification:** `grep -rn "stops at \`workspace\`\|the \`workspace\` stop" docs README.md AGENTS.md` finds only
dated history. **Dependencies:** T18. **Files:** the guide, `README.md`, `AGENTS.md`, the overview. **Scope:** S.

- [ ] **Task 20: The matrix's last rows, the clean-up, the status lines**

**Description:** **I1:** the invariant script on every matrix issue → `PASS`; one row's `ended_at` edited to overlap
another → `FAIL`; put back. **I2:** `grep -c ghs_` over every log of the build and a dump of the database → 0.
**I3:** no matrix issue carries `bot: working`; every approval that waited has exactly one queued comment (the script's
checks 1 and 2). **I4:** step 1's `shasum`s again. Clean-up with your OK: the smoke's branch deleted (your clone and
GitHub), `~/.config/sdd-agent/spec8-matrix.env` removed, kept test folders removed, the sandbox issues closed. Tick the
spec's matrix; the spec's and this plan's status lines "built and verified <date>".

**Acceptance criteria:**
- [ ] Every matrix row ticked or written down with why and the test that covers it.
- [ ] Nothing of the build left on the sandbox or your machine but what you chose to keep.

**Verification:** the four commands; the script. **Dependencies:** T19. **Files:** the spec, this plan. **Scope:** S.

### Checkpoint 6: complete

- [ ] Every matrix row and invariant passes; the four commands green; the smoke passed.
- [ ] You commit.

## Review (fresh context, 2026-11-29)

A subagent with no knowledge of this session read the spec, this plan, the overview's sections and every file the plan
changes (also the documents handler and store, the fixtures, the suites reaching the last approval, the Nest CLI's
watch-mode kill). It confirmed: `requeue` only matches `FAILED`/`IGNORED`/`DONE` (so `releaseParked` is needed); the
startup order (reset, then the recovery hook at the first tick, then claims); `withLease`'s `{claimed:false}` → WAIT;
the gate's "nothing waits" branch gives `done` in every lane once `executing` is added; WGW25's race is real; every
WG/WGW decision, row, contract, table, check, log line, the smoke, the scripts and the docs have a task; every matrix
row has a checkpoint. I checked its main claims against the code (the reply flip, the literals, `treeKillSync`
signalling every child before the app) and the prune claim with git (WP36). Its findings:

1. **High:** with the gate asked in `executing`, the reply there flips to spec 7's "already approved" and a suite goes
   red (`documents-replies:213–232`). Fixed: WP8 (null unless `done`, no throw), T11.
2. **High:** a `/retry` landing while the coding worker still runs `finish` continues the old row and posts "is coding
   #A now" on #A itself; WP25's "never the same row" was false. Fixed: WP13 (which row; one end write), WP24 (never
   this event), WP25, T13, T16.
3. **Medium:** red suites between tasks: `RouterState.workspaceTurn` and `park` break the router at T9;
   `storedEvent()` lacks `parkedAt` at T3. Fixed: the grep list, T3, T9.
4. **Medium:** a `watch` reload or Ctrl+C kills the setup command before the app's shutdown, which would post a setup
   stop; a shutdown on a third attempt would stop the run; a `kill -9` leaves the command running. Fixed: WP18 (process
   group, signals), WP10 (`InterruptedError`), WP34, T5, T10, T14.
5. **Medium:** the git fixture survives between tests (kept folders, reused issue numbers); a developer's global git
   settings could break `global-setup`. Fixed: WP23, T2, T5.
6. **Medium:** two app instances: B's reset takes A's live coding event and both code one run. A choice: WP33
   (confirmed: not supported, said in the spec).
7. **Low:** Checkpoint 5's Q3/Q4 don't fit one 60 s wait. Fixed: Q4 first, `sleep 180`.
8. **Low:** (a) an approval passed during a short wait waits a whole job with no comment (and the spec's table says
   "keeping its place" while WGW2 says "may be passed"): a choice, WP32 (confirmed: it keeps its place). (b) a hand-off
   between the coding worker's
   claim and take sees nothing: fixed, WP24.
9. **Low:** WP1's put-back must match a `PROCESSING` holder only; the sweep change must come with WP1 (T12). Fixed.
10. **Low:** the failure hook can lose the lease and leave `bot: working`; the park write could land after a `/retry`'s
    release. Fixed: WP35, WP3 (the router parks under the lease; the release clears whatever the status).
11. **Low:** a global `prune` drops your own missing worktrees; `check-ref-format` missing from WP31; the smoke's
    global check can't use the runner; the smoke's holder counted as free; `/retry` forms. Fixed: WP36, WP31, WP26,
    WP15, WP4.

Not a problem (checked): `getPushCredentials` passes through the scanning wrapper unchanged; `stopCommentOf` picks the
format by `workResultReason(cause)`; `FailingRequeue`'s rollback test holds; no startup check calls `RepoProvider`;
the `#A` and `#C`–`#E` sequences work in the listed order.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| GitHub refuses the token as an `extraheader` | High: no fetch, no push | T0's probe before any code; `GIT_ASKPASS` as the fallback |
| A code task leaves a suite red because a test builds or asserts what it changed | Medium | the grep list, each row in its task; the `workspace` stub until T15 keeps the earlier suites as they are |
| The coding worker and the normal worker race on one event, one lease or one row | High: two jobs, a lost approval, a doubled comment | disjoint statuses (`PENDING` vs `WAITING_WORKSPACE`), guarded claims, claim-then-take (WP11), WP14's guards, WP25's row rule; T12–T17's race tests |
| A restart during a job (every `npm run dev` reload) leaves an approval in the wrong place | Medium | WP1; T12's and T14's crash and shutdown tests; Checkpoints 4 and 5's `kill -9` rows |
| Your clone or settings change | High (the developer's work) | `--git-dir` for clone commands, no command in its working tree; T5's byte comparison; I4 |
| The setup command leaks the bot's secrets or the env file's values | High | WGW8's allowlist (T4's canary test); the blanking and the scan before any write (T14); E1 and C4 on the sandbox |
| `npm ci` on the sandbox is slow or the registry is down during the matrix | Low | the (slow) rows use `sleep 60` (Checkpoint 4) and `sleep 180` (Checkpoint 5); C2 expects a failing registry anyway |
| A clean folder of a dropped run (a transient error, then a cancel) stays on disk | Low (disk only) | listed at every start (WP25); the guide says how to remove it |
| A `watch` reload or Ctrl+C during `npm ci` posts a stop | Medium: a stop comment for nothing, on every reload during a job | WP18's signal rule; T5's and T14's tests that kill the command from outside |
| A `kill -9` leaves `npm ci` writing into the folder the next pass creates | Medium: a broken install for spec 9's tests | WP34's record and kill before the folder is touched |
| `gemini-4-carbon` hangs during `#B`'s Spec or `#F`'s questions | Low (two model calls in the matrix) | one sandbox commit to another model and one back (spec 12's build) |

## Open Questions

None: WP1, WP2, WP32, WP3 and WP33 confirmed 2026-11-29, all as recommended. T1 writes them into the spec.
