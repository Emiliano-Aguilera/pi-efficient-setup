# pi-efficient-setup

How I run AI coding agents on a **Claude subscription** without burning through its limits: Claude plans and decides, a much cheaper model does the bulk of the work, and a few small extensions stop the expensive model from wasting tokens.

This repo is my working configuration, cleaned of anything personal. It is meant to be read first and copied second. If you just want it installed, open this folder in a coding agent and ask it to follow [`AGENTS.md`](AGENTS.md).

---

## The problem

A Claude Pro/Max plan has a 5-hour and a weekly limit. Most of what burns it isn't the hard thinking. It's the routine work around it:

- **Exploration and command output.** Reading 30 files, running tests, or scraping docs puts thousands of tokens into the context of your most expensive model, and every later turn pays for them again.
- **Routine edits.** A clear, well-scoped change doesn't need the best model to type it out.
- **Cold-cache rewrites.** Claude caches your conversation for an hour. Come back after lunch to a 200k-token thread, and your next message re-sends all of it at full price.
- **Compaction on the big model.** Summarizing a long thread with Opus costs about as much as the thread itself.

## The idea

**Use the expensive model for judgement and a cheap model for everything else.** In practice:

1. **One coordinator, many cheap children.** Claude Opus is the coordinator. It talks to me, makes the plan, and decides. Anything mechanical goes to a *child* agent on a cheaper model (Gemini 4 Neon at low thinking, through my Google AI Pro plan). Only the child's short report comes back into Claude's context.
2. **Children get a role, not a conversation.** Each child starts with `Role: <name>` and a self-contained brief. It never sees the coordinator's chat, so the brief has to name exact files and the exact change. That makes delegation cheap and predictable.
3. **Trust, but verify mechanically.** A code-change brief ends with `done-when: <shell command>`, a command that succeeds only when the work is right. The coordinator runs it itself after the child reports. For risky or large changes, a second child (the *auditor*) checks the diff. It sees only the original brief, never the worker's own account of what it did.
4. **Never pay twice for the same context.** The coordinator's prompt cache is tracked. If it went cold and the thread is big, the thread gets compacted on a cheap model *before* the message is sent.
5. **Keep raw output out of the expensive context.** Logs, search results and old transcripts stay on disk. Children read them and return the few lines that matter.

These ideas work in any harness that can start a sub-agent on another model. The rest of this README shows how I wire them up with T3 Code + Pi, which is the best fit I've found.

---

## How I use it day to day

I open a thread in **T3 Code** on the `pi` provider with `claude-opus-5-5`, and I just talk to it. Behind the scenes:

- **Questions about the code or setup** ("why does X fail?", "where is Y handled?"). Claude starts right away. If answering takes more than about five tool calls, it sends a `bash-runner` child to dig and gets back the evidence (`file:line` plus the relevant output), not the 50 files it read.
- **Web research.** A `web-researcher` child searches docs, Reddit and Hacker News, saves the raw pages under `/tmp`, and returns a cited summary.
- **Code changes beyond a small fix.** Claude first lists the stages: what it does itself, what goes to a `cheap-worker` child, and whether a `plan-auditor` checks the plan or an `auditor` checks the result. Then it **waits for my OK**. After the child finishes, Claude runs the `done-when` command. If the check fails, it tightens the brief and retries once one thinking level higher (low → medium → high). If that also fails, it does the work itself.
- **Long threads.** I don't manage the cache. A status line shows `cache warm until 14:32` or `⚠ CACHE COLD`. If I come back to a cold, large thread, it is compacted on Haiku automatically and then my message is sent. Above 300k tokens with a warm cache, I get a card asking whether to compact first.
- **After a compaction.** Claude is told where the full transcript lives. When it needs an old detail, it sends a `bash-runner` to grep it with `transcript-text` instead of guessing.

Child runs are always async: Claude starts the child, ends its turn, and is woken when the child finishes. Meanwhile I can keep chatting or start other work.

---

## Why it's built this way

Every choice below replaced something I tried first.

### Claude runs through Pi, not T3's built-in Claude driver
[Pi](https://github.com/earendil-works/pi) is an agent harness with extensions: TypeScript hooks that can rewrite prompts, intercept messages and control compaction. [`pi-claude-code`](https://github.com/earendil-works/pi-claude-code) lets Pi use a Claude subscription through the official `claude` CLI. All the token-saving logic here lives in Pi extensions. With T3's built-in `claudeAgent` provider, none of it runs.

### The cheap worker is Gemini 4 Neon at *low* thinking
I tried several cheap workers first: Gemini Hydrogen at high thinking, then DeepSeek V4.1 Flash through a Mistral subscription. Two things decided it:

- **Cost per finished task, not per token.** Neon is pricier per token than Hydrogen but thinks far less per level. One benchmark of tasks per month on Google AI Pro put Neon-low at roughly 3× more tasks than Hydrogen-high, and Neon-medium beat Hydrogen-high on both cost and quality.
- **Subscription terms change.** Mistral started metering third-party harnesses against its much smaller API allowance, so I cancelled it.

Auditors start at `medium` because missing a bug costs more than the extra thinking tokens. The worker is one block in [`pi/delegation.md`](pi/delegation.md), so switching it is a small edit (see [Adapting it](#adapting-it)).

### Delegation is always async
A blocking `delegate_task` call hits Pi's 5-minute HTTP idle timeout on long child runs. The child keeps running, the parent sees an error and retries, and you pay twice. `delegate-async.ts` rewrites every call to async.

### Children are fenced in by role
When Pi itself runs a child, `role-guard.ts` gives it only its role prompt. It strips the coordinator's delegation rules and personal instructions, so the child can't start its own children. Read-only roles can write only to `/tmp`. Dangerous shell commands (commit, push, reset, package installs, reading `.env`, `curl` outside research) are blocked. Children on Antigravity follow the same role files by instruction, not by enforcement.

### The cache guard compacts automatically, but only when it's free
`pi-claude-code` uses Claude's 1-hour prompt cache. T3 stops idle Pi processes after 30 minutes, so nothing in memory knows the cache's state. The guard therefore reads the session file. My first version asked before every cold send. Then a background agent woke an idle 200k thread with nobody watching, re-sent it all at full price, and the dialog just sat there unanswered. Compaction loses nothing, because the full transcript stays on disk. So a cold cache over 60k now compacts silently. Above 300k with a *warm* cache, compacting is a real trade-off, so it asks. It only asks on messages I typed, never on automated wakes.

### Compaction runs on Haiku
`cheap-compaction.ts` summarizes with Haiku 5.5 instead of the coordinator model. Pi can only compact with models registered in Pi, so the Antigravity worker can't be used here.

### Roles live in Antigravity's skills folder
Antigravity loads skills only from `~/.gemini/config/skills/<name>/SKILL.md`, and it refuses skill files that are symlinks pointing elsewhere. So the real files live there, and Pi's `~/.pi/agent/roles/<name>.md` are symlinks *to* them. One copy serves both harnesses.

### One rules file, plus delegation rules only for coordinators
`~/.pi/agent/AGENTS.md` holds my general working rules and is loaded everywhere. The delegation rules live in a separate `delegation.md`, so only coordinators get them: Pi loads it as Claude's model prompt, and Gemini coordinators get it through an include in `GEMINI.md`. A cheap model running solo, or a child, never sees "delegate everything" instructions.

### Rejected along the way
- **Claude Code's native sub-agents.** Locked to Claude models, so no quota saving.
- **Pi's `anthropic` OAuth provider.** It impersonates Claude Code. `pi-claude-code` uses the official CLI instead.
- **Keeping the cache warm with pings.** `pi-claude-code` forces the 1-hour cache, and pinging an idle thread costs quota for nothing.
- **Auto-compaction at 300k mid-turn.** It interrupted agents in the middle of work. Pi's default threshold plus the send-time guard works better.
- **Hydrogen at high thinking as the worker.** More quota per task than Neon at medium.

---

## What's in the repo

- **`pi/extensions/`:** the Pi extensions. Each file starts with a comment saying what it does.
  - `delegate-async.ts`: forces async delegation.
  - `role-guard.ts`: enforces child roles.
  - `model-prompts.ts`: loads `model-prompts/<model>.md` into coordinator sessions. `/dsh` toggles it off.
  - `cache-guard.ts`: shows the cache status and decides when to compact before sending.
  - `cheap-compaction.ts`: compacts on Haiku.
  - `claude-tool-guard.ts`: repairs half-finished tool calls that would otherwise jam a Claude thread with HTTP 400s.
  - `compaction-pointer.ts`: tells Claude where the pre-compaction transcript is.
- **`pi/delegation.md`:** the coordinator's delegation rules and the choice of worker model.
- **`pi/roles/`:**
  - `cheap-worker`: implements a scoped change.
  - `bash-runner`: commands and read-only investigation.
  - `web-researcher`: web research.
  - `plan-auditor`: checks a plan against the real code before work starts.
  - `auditor`: checks a finished diff.
- **`pi/AGENTS.md`:** a starter set of general rules. Replace them with your own and keep the `## Roles` section.
- **`pi/model-prompts/claude-haiku.md`:** an empty file, so Haiku sessions don't get the coordinator prompt.
- **`pi/settings.template.json`:** the Pi settings that matter (Claude via `pi-claude-code`, cache warming off).
- **`bin/transcript-text`:** prints readable lines from a session `.jsonl`, for grepping old transcripts.
- **`verify.sh`:** a read-only health check of an installed setup.

## Installing

You need [T3 Code](https://t3.codes), [Pi](https://github.com/earendil-works/pi), the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) logged in, and an Antigravity (Google AI Pro) login in T3. Then either:

- **Ask an agent.** Open this repo in Pi, Claude Code, Codex or similar and say *"install this setup by following AGENTS.md"*.
- **Do it yourself.** The steps in [`AGENTS.md`](AGENTS.md) are a short list of copies and symlinks.

Afterwards, run `./verify.sh`.

## Adapting it

- **Different worker model.** Edit the worker block in `pi/delegation.md`. Ask T3's `orchestrator_capabilities` tool which providers, models and option names you have. A Pi-hosted worker (e.g. Haiku via `claude-code`) also gets `role-guard.ts`'s hard limits, at the cost of using Claude quota.
- **No Antigravity.** Put the roles straight into `~/.pi/agent/roles/` as files and skip everything under `~/.gemini`.
- **No T3.** The extensions still work in plain Pi, but `delegate_task` is a T3 tool. You'd need another way to start child agents, and then the ideas above are what carries over.
- **Thresholds.** The cold-cache (60k) and high-context (300k) limits are constants at the top of `cache-guard.ts`. The "beyond about five tool calls" rule and the audit triggers are plain sentences in `delegation.md`.
- **Your own voice.** `delegation.md` and `pi/AGENTS.md` are written in the first person ("wait for my OK"). Edit them to match how you want to work.
