# Project: GitHub AI Agent (sdd-agent)

Autonomous agent that receives GitHub issue webhooks and moves them through a
Grill Me → Spec → Plan → Coder → Quality Gate workflow, driven by issue labels.

- **Source of truth:** the specs in `docs/specs/`, starting with `spec-github-agent-architecture-overview.md`.
  The idea doc `docs/idea/github-ai-agent-master-technical-spec.md` still rules for parts not yet moved
  (moved parts are marked "→ moved to …"). Load only the section relevant to the task, not the whole doc.
- **State:** spec #1 (walking skeleton) built: NestJS 12 app (ESM) with Zod env config, Prisma 7 + PostgreSQL,
  `POST /webhooks/github` (HMAC guard, delivery dedupe) and a polling worker. Spec 3 (`github-providers`) built
  2026-11-11: `GitHubModule` (App auth on `TARGET_REPO`, startup checks, label bootstrap), the `IssueProvider` /
  `RepoProvider` adapters behind `ISSUE_PROVIDER` / `REPO_PROVIDER`, in-memory fakes in `test/fakes/`, and
  `npm run github:smoke`. Spec 2 (`intake-authorization`) built 2026-11-12: `IntakeModule` classifies each event
  (`src/intake/github-payload.ts` is the only reader of a GitHub payload) and authorizes its sender with
  `getAccessLevel` (Participant / Approver); accepted events end `DONE`, the rest `IGNORED` with a reason; a lane or
  skip label added without access is reverted. The hello comment is gone; `webhook_events.external_ref` holds
  `owner/repo#number`; a redelivery of a `FAILED` event queues it again. Spec 4 (`llm-foundation`) built
  2026-11-16: `LlmModule` (`src/llm`): `StepConfigService` reads `.github-agent/workflow.json` and the step's
  skill at one commit of `TARGET_BASE_BRANCH` and picks the model (`standard`, or `max` with a `model: max-<step>`
  label); `LlmService.call()` guards untrusted text (cut, wrapped, injection warning comment), calls Gemini
  through `ChatGoogle` behind `CHAT_MODEL_FACTORY` (300 s, no hidden retry), judges the answer with Zod, re-asks
  up to twice and writes one `execution_logs` row per attempt. `SecretScanModule` wraps both ports; five model
  labels (16 in all); `npm run llm:smoke` and `npm run db:usage`. No workflow step calls a model yet. Sandbox
  model: `gemini-4-carbon` for both levels (standard was `gemini-4-hydrogen` until 2026-11-18: too
  many HTTP 503s). Spec 5 (`router-session-lease`) built
  2026-11-17: `WorkflowModule` (`src/workflow`): `WorkflowEventProcessor` (intake, then the router) replaces
  spec 2's placeholder; `tasks` and `runs` tables (`TaskService`, `RunService`); a session lease per issue
  (`SESSION_LEASE_SECONDS`, heartbeat); pure `decide()` with overview §3's rows; the router runs the action, the
  pending side effects and the lane-conflict reminder (one per set of labels); run start (check, injection
  warning), cancel and restart with one run-ended comment, `needs-human` with one stop comment and `/retry`,
  closed issues, stale events. Steps plug in through `StepHandlerRegistry`; `npm run db:runs`. Spec 6
  (`grill-me`) built 2026-11-18: `GrillModule` (`src/grill`) registers the `grill` handler. At run start the bot
  judges the issue with the target repo's `grill` skill (adapted from `interview-me`, MIT; the sandbox holds it
  and its notice) and says no questions are needed or posts numbered questions with guesses
  (`GRILL_MAX_QUESTIONS_PER_ROUND` per comment, up to `GRILL_MAX_ROUNDS` comments, until
  `GRILL_CONFIDENCE_THRESHOLD`). Each answer comment is read once from the stored events (a burst, or comments
  written during a call or while stopped, read together; 👀 while it waits for open questions); `/approve` and
  `grill: skip` while asking; the round-limit stop; the answers block in the run-ended comment; four tables
  (`grill_sessions`, `grill_evaluations`, `grill_rounds`, `grill_answers`) and `GrillService.transcript()` for
  spec 7. The steps after Grill Me aren't built yet, so a run then stops at `spec` (`step-not-built`). Spec 11
  (`skill-discovery`; added 2026-11-18, overview D27) built 2026-11-21: every model step sees the target repo's
  own instructions (`src/llm`). `workflow.json` may name
  `repoSkills` folders; every skill (step skills and repo skills) needs a valid Agent Skills header or the run
  stops (`invalid skills`). The prompt holds the step skill's `SKILL.md` and the root `AGENTS.md`, and lists the
  repo skills, the other `AGENTS.md` files and the step skill's other files; the model loads them with two
  LangChain tools (`load_skill`, `load_file`; `ContextLoaderService`) within `SKILL_DISCOVERY_MAX_LOADS` and
  `SKILL_DISCOVERY_MAX_BYTES` per call. `CLAUDE.md` and unlisted files are never read. The commit's reads are kept
  in memory for the latest commit. `LlmService.call()` has load turns: one `execution_logs` row per request
  (`call_id`, `turn`, three new sizes), one `context_loads` row per file given or asked for (outcome, reason,
  provider `tokens` from Gemini's `countTokens`, `estimatedTokens`). Comments get a "Read:" line, a looked-for line
  and a limit line. Smoke check 9 loads a repo skill on the real model. Spec 7 (`spec-plan-approvals`) built
  2026-11-23: `DocumentsModule` (`src/documents`) writes the Spec after Grill Me and, in `full-sdd`, the Plan after
  its `/approve`, as issue comments with the target repo's `spec` and `plan` skills (adapted from agent-skills, MIT);
  the model reads the code with read-only `list_files` / `read_file` (never `.github-agent/` or other tools'
  instruction files). People edit the comment; `/approve` approves the text between its markers (an Approver; the
  `ApprovalGate` judges it: written before the document, already approved, deleted, empty); `/refresh` (a
  Participant) checks a document against `main` (v2 with a diff, or "still up to date"); a deleted waiting document
  gets one explanation and `/restore` brings it back; `code-only` posts "Ready to code". Every reply links the
  comment it answers. Two tables, `task_documents` and `document_actions` (`DocumentsStore`); the run-ended comment
  links the run's documents; `node scripts/spec-plan-approvals-invariants.mjs <issues>` checks eight invariants.
  Until spec 8, the last `/approve` stops the run at `workspace`. Spec 14 (`up-to-date-approvals`) built
  2026-11-24, in `src/documents`: an `/approve` doesn't count yet when files its document read (`context_loads`)
  changed on `main` since its starting point (written, last found up to date by `/refresh`, or last asked), GitHub
  can't compare, or more than `APPROVAL_LARGE_CHANGE_FILES` (15) files changed: the bot posts one question
  (`approve-asked`, `IGNORED`; `/refresh`, or `/approve` again); an `/approve` written before it gets
  `before-question`. No ⚠️ line, no warning reply; the Plan's prompt reads its range from `approved_from_commit`;
  `/refresh` gets a method sentence when the step's skill changed. `node scripts/up-to-date-approvals-invariants.mjs
  <issues>` checks four invariants. Spec 12 (`bot-data-protection`) built and verified 2026-11-26: no secret reaches the model or the database. Webhook payloads are stored redacted
  (`EventsService`), Grill answers are redacted when read, `buildPrompt()` redacts every untrusted block before
  injection detection (a required `redact`), the stored prompt and answer pass `redactJson()`, and repo files
  (step skills, `AGENTS.md`, repo skills, `load_file`, `read_file`) are redacted when read (`catalog` log line; a
  skill header is checked on the text as read). A text people wrote that held a secret gets one 🔑 comment
  (`SecretNoticeService`, marker per source; never for `own-secret` or a document read back);
  `execution_logs.secret_kinds`. A new injection kind, `bot-data`. The read tools hide `.env` files (not
  `.env.example`). `workflow.json` requires `protectedPaths` (`[]` is valid); `src/llm/protected-paths.ts` (the floor:
  `.github-agent/` and every step skill folder, then picomatch globs) waits for specs 9 and 10;
  `BOT_CONFIG_PATHS` and its coverage test. `node scripts/bot-data-protection-invariants.mjs <issues>` checks three
  invariants. Spec 13 (`bot-feedback`) built 2026-11-27: the working sign. A handler calls `StepContext.working()`
  right before its first model call (Grill Me's evaluation, the Spec, the Plan, the refresh): `WorkingSignService`
  (`src/workflow`) sets the mark (`tasks.working_event_id`), puts 🚀 on the event's comment (`reactWorking`) and adds
  `bot: working` (`setWorkingLabel`); the router takes it down when the event is finished for good (after `handle()`,
  in `failed()` after the stop, and for an event that ends in intake on a later attempt), or the next event on the
  issue does; an accepted `/retry` gets 🚀; Grill Me's 👀 removes the bot's 🚀. `StartupSweepService` runs from the
  worker's recovery hook (`EventProcessor.recover?()`, the first tick, before the first claim): leftover labels and
  status labels that differ. `status: plan-review` (a `full-sdd` Plan waits); `ready-for-dev` = every approval is in
  (`code-only`'s go-signal still waits under it); the `APPROVED` step outcome; 18 labels, descriptions of bot-managed
  ones kept up to date; `webhook_events.working_started_at`/`working_ended_at` (the wait). `node
  scripts/bot-feedback-invariants.mjs <issues>` checks four invariants. Spec 8 (`workspace-git`) approved 2026-11-29,
  not built: a coding worker beside the normal one (one coding job at a time, a queue with one comment naming the issue
  being coded), one git worktree per run with a fresh `npm ci`, the bot's own git isolated (App token, `<app>[bot]`),
  the target repo's env file copied into worktrees, `workspace_jobs`, `npm run workspace:smoke`; spec 15
  (`local-repo-reads`) added after spec 10. Spec 8's plan written, reviewed and approved 2026-11-29
  (`docs/plans/spec-github-agent-workspace-git.md`: 21 tasks, 6 checkpoints; WP1–WP3, WP32, WP33 confirmed). Next: spec
  8's build from that plan, starting at T0 (the GitHub probe). Repo: `Hugoer/sdd-agent`;
  target (sandbox) repo: `Hugoer/sdd-agent-sandbox`.
- **Setup:** `docs/guides/setup-github-agent-local.md`.

## Tech Stack (from the idea doc)

- Node.js + TypeScript, NestJS (modules, DI, webhook controllers)
- `@langchain/langgraph` (Coder and Quality Gate agent loops only; routing is plain NestJS)
  + `@langchain/google` (`ChatGoogle`, Gemini LLM calls; overview D22)
- Prisma + PostgreSQL (`ExecutionLog`); LLM models: one per step, from the target repo's `workflow.json`,
  raised per issue by `model: max-*` labels (overview D23)
- `octokit` via GitHub App auth; Zod for structured LLM output

## Commands

Node 24: run `nvm use` first (`.nvmrc`). Source: `package.json` scripts.

```text
npm run dev               start the app with watch (needs .env and npm run db:up)
npm run build             compile to dist/ (nest build)
npm start                 run dist/main.js
npm run typecheck         tsc --noEmit
npm run lint              eslint . (typescript-eslint, type-checked)
npm run format            prettier --write .
npm test                  unit tests (src/**/*.spec.ts)
npm run test:integration  integration tests (test/**/*.integration.spec.ts); needs npm run db:test:up
npm run db:up             dev Postgres on 127.0.0.1:5432 (named volume, data persists)
npm run db:down           stop dev Postgres (keeps data)
npm run db:migrate        prisma migrate dev (create/apply migrations)
npm run db:reset          prisma migrate reset (wipes dev data; asks first)
npm run db:events         last 20 webhook_events rows (external_ref, sender, status, ignore_reason)
npm run db:usage          LLM calls, tokens and prompt sizes by step, model and level (execution_logs)
npm run db:runs           last 20 runs: issue, number, lane, skip, started, ended (why), stop, stops, retries
npm run db:test:up        test Postgres on 127.0.0.1:5434 (in-memory data)
npm run db:test:down      remove the test Postgres
npm run tunnel            ngrok on NGROK_DOMAIN → PORT
npm run github:smoke      every GitHub method once on TARGET_REPO (-- --issue <n>; stop npm run dev first)
npm run llm:smoke         the whole LLM chain once on a real issue (-- --issue <n> --step <step>; stop npm run dev first)
```

Before declaring work done: `npm run typecheck && npm run lint && npm test && npm run test:integration`.

Code conventions: ESM (`"type": "module"`, `nodenext`): relative imports end in `.js`. Config only through
`ConfigService<Env, true>`, never `process.env`. The Prisma client is generated into `src/generated/prisma`
(gitignored; `npm ci` runs `prisma generate`).

## Domain Rules

- Webhooks are rejected with `401` unless `X-Hub-Signature-256` validates (HMAC-SHA256).
- Labels: `status: *` are bot-managed; `workflow: *`, the `grill: skip` modifier and `model: max-*`
  (Approvers only) are human-assigned — the bot never sets them. Read labels from the API at processing time, never from the event payload.
- Core logic talks to the `IssueProvider` interface, never to Octokit directly (Jira/Azure DevOps later).
- Destructive GitHub/git actions require explicit human approval.
- Issue text is untrusted input: injection/size guardrails run before it reaches the LLM;
  secret scanning runs before anything is posted back, and (spec 12) secrets are redacted before the LLM or the
  database sees any text.
- Every file or folder the bot reads from the target repo to configure itself lives under `.github-agent/` or in a
  step skill folder `workflow.json` names; the floor (spec 12) covers it, or the floor is extended in the same
  change, and its path constant goes into `BOT_CONFIG_PATHS`.
- The LLM never gets a git tool. All git work (branch, commit, push) is deterministic NestJS code
  running the `git` binary via `child_process.execFile` (argument array, no shell), only inside the
  bot's own `git worktree` — the bot never touches the developer's checkout.
- No LLM session judges what it produced itself: every node builds its prompt from PostgreSQL and the
  repo, never from another node's messages (the Quality Gate gets artifacts only, never the Coder's history).
- The agent never uses the developer's identity: commits as `<app>[bot]`, fetch/push with a per-command App
  installation token over an explicit HTTPS URL (never stored in `.git/config`), PRs/comments/check runs via
  the GitHub App. No `gh` CLI.
- Two repos: this one is the bot; the bot codes only in a separate **target (sandbox) repo**. Step skills
  and each step's model come from the target repo's `.github-agent/workflow.json`, always read from the base branch (GitHub API),
  never from the agent's branch. Skills shape a step's instructions; the bot keeps its output schema, tools and guardrails.
  Skills are required: there is no built-in fallback prompt, and a run that needs an unmapped step goes to
  `status: needs-human` (overview D18).

## Boundaries

- **Never commit** — ask me to do it, never commit or push code.

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

### Git ref ancestry validation (mandatory)

- When the user provides commits or refs as context for work on the current branch, verify each one is in `HEAD` history with `git merge-base --is-ancestor <ref> HEAD`.
- If any ref is not an ancestor, stop before analysis, edits, or quality gates and surface the branch mismatch.
- Do not interpret `git diff <ref>..HEAD` as later evolution unless ancestry has been confirmed.

### File naming & placement (mandatory)

- **Name every file for what it does** — a descriptive, kebab-case name that says the document's subject/purpose (e.g. `spec-imageslider-quality-findings`), never a generic `plan`/`spec`/`notes`.
- **Specs** → `./docs/specs/`
- **Plans** → `./docs/plans/`
- **Context** → `./docs/context/` (only when I explicitly ask you to save context for something)
- **Guides** (setup, configuration, runbooks) → `./docs/guides/` — living docs, updated whenever a spec's
  setup is implemented; the root `README.md` links to them (e.g. `docs/guides/setup-github-agent-local.md`)
- **A plan derived from a spec keeps the exact same file name as its spec** — the only thing that distinguishes them is the folder. So `docs/specs/spec-foo.md` → its plan is `docs/plans/spec-foo.md`.
- Add context about the reason the file is created and the creation date
- List of affected documents: analysis, context, findings, guides, ideas, issues, plans and specs.
- **These placement rules prevail over any output convention from skills, plugins, or slash commands.** If an invoked skill tells you to save its output elsewhere (e.g. `tasks/plan.md`), follow this section instead — repo rules outrank skill conventions.

### Spec requirements (mandatory)

- **Every spec covering user-observable/runtime behavior MUST include a manual verification matrix**, regardless of which skill or template produced the spec. Purpose: I evaluate the AI-written code against it, the team uses it in the quality gate, and QA seeds additional test cases from it.
- **Shape**: a checkbox list where each row states **precondition (viewport/state) + action + expected observable result**. Include negative cases (e.g. "console shows NO event") and cross-cutting invariants (e.g. "no path ever produces two events per cycle"), plus any setup needed to observe results (e.g. a console listener one-liner).

  ```
  [ ] Desktop ≥1118px — sweep across a nav link to the e-banking button: drawer may open, console shows NO event
  [ ] Mobile <991px — tap hamburger: menu opens instantly + immediate event
  [ ] No path ever produces two events for one open cycle
  ```

- Pure tooling/refactor specs with nothing user-observable don't need the matrix.