# Agent guide: installing and changing this setup

For coding agents. Humans: read `README.md` first; it explains what this is and why. This file says how to install it, what must stay true, and where it breaks.

`pi/AGENTS.md` is a different file: it is the rules file that gets *installed*. Do not confuse it with this one.

## Ground rules

- Never overwrite a user's existing file without showing them a diff and getting a yes. This applies especially to `~/.pi/agent/AGENTS.md`, `~/.pi/agent/settings.json`, and `~/.gemini/GEMINI.md`. Merge, don't replace.
- Never commit, install packages, or touch `.env` files unless asked.
- Before writing anything, ask the user two things: do they use Antigravity (Google AI Pro) as the worker, and do they use T3 Code? The steps differ.

## Install

Paths: `P=~/.pi/agent`, `G=~/.gemini`, repo root `R`.

1. **Prerequisites (check, don't install):** `pi --version`, `claude --version` (logged in with `claude auth login`), `python3`. If Antigravity is used, the user must have logged in to it once in T3.
2. **Extensions:** copy `R/pi/extensions/*.ts` → `P/extensions/`.
3. **Delegation rules:** copy `R/pi/delegation.md` → `P/delegation.md`, then `ln -sfn P/delegation.md P/model-prompts/claude.md`. Copy `R/pi/model-prompts/claude-haiku.md` → `P/model-prompts/`. (`model-prompts.ts` picks a file by model-name prefix, so `claude.md` covers Opus/Sonnet. The empty `claude-haiku.md` keeps Haiku from coordinating.)
4. **Roles:**
   - With Antigravity: for each `R/pi/roles/<name>.md`, copy it to `G/config/skills/<name>/SKILL.md` as a **real file**, then `ln -sfn G/config/skills/<name>/SKILL.md P/roles/<name>.md`.
   - Without Antigravity: copy `R/pi/roles/*.md` → `P/roles/`.
5. **Rules file:** if `P/AGENTS.md` doesn't exist, copy `R/pi/AGENTS.md`. If it exists, append only the `## Roles` section from `R/pi/AGENTS.md`.
6. **Antigravity rules** (with Antigravity only): `G/GEMINI.md` must be a regular file containing:
   ```
   @[AGENTS.md](<absolute P>/AGENTS.md)

   @[delegation.md](<absolute P>/delegation.md)
   ```
   Use absolute paths. If `G/GEMINI.md` already has content, keep it and add these lines.
7. **Pi settings:** if `P/settings.json` is missing, copy `R/pi/settings.template.json`. Otherwise merge in: `"cacheWarming": "off"`, `"git:github.com/earendil-works/pi-claude-code"` in `packages`, and `defaultProvider`/`defaultModel` if the user wants Claude as the default.
8. **Helper:** copy `R/bin/transcript-text` → `~/.local/bin/` (mode 755). Check that `~/.local/bin` is on `PATH`.
9. **T3 settings** (`~/.t3/userdata/settings.json`, or the T3 UI):
   - `providerInstances.pi.config.launchArgs = "--approve"`. Without it, T3 stalls on Pi's tool approval prompts.
   - Top-level `"idleCompaction": "off"`. The Pi extensions own compaction.
   - Antigravity: leave `providerInstances.antigravity.config.binaryPath` as `""` (T3's managed runtime). T3 runs it with its own profile directory `H=~/.t3/userdata/providers/antigravity/<hash>/`. Create two symlinks there if missing: `H/GEMINI.md → G/GEMINI.md` and `H/config/mcp_config.json → G/config/mcp_config.json` (the second only if that file exists). T3 already links `H/config/skills → G/config/skills`. Without `H/GEMINI.md`, Antigravity coordinators and children load no rules and ignore `Role:`.
   - Use the `pi` provider (not `claudeAgent`) for Claude coordinator threads.
10. **Verify:** `R/verify.sh` must exit 0. Then smoke-test: start a T3 thread on `pi` + `claude-code/claude-opus-5-5`, ask for a read-only investigation needing more than five tool calls, and confirm it delegates a `Role: bash-runner` child on Antigravity that answers in the role's format.

## Invariants (what breaks if violated)

- **Skills are real files.** Antigravity refuses skill files that are symlinks pointing outside its skills directory. The symlinks go the other way: Pi role → skill.
- **`P/model-prompts/claude.md` is a symlink to `P/delegation.md`.** Two copies drift apart.
- **Delegation rules never go into `P/AGENTS.md`.** That file is loaded by every session, including children and cheap models running solo, and they would start delegating.
- **`delegate-async.ts` stays installed.** Blocking delegation hits Pi's 5-minute idle timeout and runs the child twice.
- **Compaction models must be registered in Pi.** `cheap-compaction.ts` cannot use Antigravity. Check with `pi --list-models`.
- **Role names must match** across the `Role:` lines in `delegation.md`, the files in `P/roles/`, and the skill folders. `verify.sh` checks this.

## Pitfalls

- **Role restrictions are enforced only for Pi children.** `role-guard.ts` runs only in Pi. Antigravity children follow the role by instruction, so their limits depend on T3's runtime mode (`approval-required` vs `full-access`).
- **The cache state is estimated from time.** Editing `AGENTS.md` or `delegation.md` mid-session changes the prompt prefix and breaks the cache early, without the banner knowing. Start a new thread after such edits.
- **Antigravity login after a reboot.** On Linux, if the desktop keyring stays locked (no desktop login), Antigravity can't read its token and asks for a browser sign-in. Fix: copy the keyring entry (`secret-tool lookup service gemini username antigravity`) to `H/antigravity-acp/antigravity-oauth-token`, mode 600.
- **Cache-guard card with no Cancel.** If the user closes the "Compact, then send / Send anyway" card without choosing, the T3 turn can stay open until they press Stop.
- **`pi-claude-code` is unpinned.** If it ever applies `pi-ai`'s tool cleanup itself, `claude-tool-guard.ts` becomes redundant and can be removed.

## Changing things

- **Worker model:** edit the model, provider and option lines in `pi/delegation.md`. Get valid IDs from T3's `orchestrator_capabilities` tool: option names differ per provider (`thought_level` on Antigravity, `thinking` on Pi, `effort` on Claude/Codex). If the worker can't load skills or project rules, it must be able to read `P/roles/<name>.md`, so a Pi-hosted worker is the safest alternative.
- **Thresholds:** the constants at the top of `pi/extensions/cache-guard.ts` (cold-cache and high-context limits, cache TTL) and `MODEL_CHAIN` in `cheap-compaction.ts`.
- **A new role:** add `pi/roles/<name>.md` with `name`/`description` frontmatter, install it as in step 4, and reference it in `delegation.md`. If it must not write files, add it to `READ_ONLY_ROLES` in `role-guard.ts`.
- **After any change** to the installed files, rerun `verify.sh`.
