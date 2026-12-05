/**
 * Send guard: tracks Claude's 1-hour prompt cache in the status bar, compacts before
 * sending a new user message into a cold cache (>60k), and asks above 300k context.
 */
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

export interface CacheState {
	warm: boolean;
	expiresAt?: number;
}

const STATUS_KEY = "cache";
const CACHE_TTL_MS = 60 * 60_000;
const COLD_CACHE_COMPACT_THRESHOLD = 60_000;
const HIGH_CONTEXT_COMPACT_THRESHOLD = 300_000;

function isDelegatedThread(): boolean {
	return process.env.T3CODE_THREAD_ID?.startsWith("thread:delegated-task:") ?? false;
}

export function isAutomatedPrompt(text: string): boolean {
	return text.startsWith("[T3 Code: ") || text.startsWith("Delegated task ");
}

/** Cold cache: compact automatically. High context with a warm cache: ask. */
export function compactPlan(
	tokens: number | null | undefined,
	coldCache: boolean,
): { title: string; ask: boolean } | undefined {
	if (tokens == null) return undefined;
	const highContext = tokens > HIGH_CONTEXT_COMPACT_THRESHOLD;
	const coldLarge = coldCache && tokens > COLD_CACHE_COMPACT_THRESHOLD;
	if (coldLarge) {
		const what = highContext ? "CACHE COLD & HIGH CONTEXT" : "CACHE COLD";
		return { title: `⚠ ${what}: ${tokensK(tokens)} context. Compacting before sending.`, ask: false };
	}
	if (highContext) {
		return { title: `⚠ HIGH CONTEXT: ${tokensK(tokens)} tokens (>300k). Compact first?`, ask: true };
	}
	return undefined;
}

/** Computes whether Claude's 1-hour prompt cache is warm for `modelId` on this branch. */
export function cacheState(entries: readonly SessionEntry[], modelId: string, now = Date.now()): CacheState {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type === "compaction") return { warm: false };
		if (entry.type !== "message") continue;
		const message = entry.message as {
			role?: string;
			provider?: string;
			model?: string;
			timestamp?: number;
		};
		if (message.role !== "assistant" || message.provider !== "claude-code") continue;
		if (message.model !== modelId || typeof message.timestamp !== "number") return { warm: false };
		const expiresAt = message.timestamp + CACHE_TTL_MS;
		return now < expiresAt ? { warm: true, expiresAt } : { warm: false };
	}
	return { warm: false };
}

function formatHHMM(ms: number): string {
	const d = new Date(ms);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	return `${hh}:${mm}`;
}

function tokensK(tokens: number): string {
	return `${Math.round(tokens / 1000)}k`;
}

export default function cacheGuard(pi: ExtensionAPI) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let refreshSeq = 0;
	// Lazy-load role-guard so importing `cacheState` under plain Node 22 doesn't pull in package runtime imports.
	let roleGuardPromise: Promise<{ isSubagentSession: (ctx: ExtensionContext, prompt?: string) => boolean }> | undefined;

	function loadRoleGuard() {
		return (roleGuardPromise ??= import("./role-guard.ts"));
	}

	function clearTimer() {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	}

	async function refresh(ctx: ExtensionContext, model = ctx.model) {
		const seq = ++refreshSeq;
		clearTimer();
		if (!ctx.hasUI) return;
		const { isSubagentSession } = await loadRoleGuard();
		if (seq !== refreshSeq) return;
		clearTimer();

		if (model?.provider !== "claude-code" || isDelegatedThread() || isSubagentSession(ctx)) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		const now = Date.now();
		const state = cacheState(ctx.sessionManager.getBranch(), model.id, now);
		if (state.warm && state.expiresAt !== undefined) {
			ctx.ui.setStatus(STATUS_KEY, `cache warm until ${formatHHMM(state.expiresAt)}`);
			timer = setTimeout(() => {
				timer = undefined;
				void refresh(ctx);
			}, Math.max(0, state.expiresAt - now));
			timer.unref();
			return;
		}
		const tokens = ctx.getContextUsage()?.tokens;
		ctx.ui.setStatus(
			STATUS_KEY,
			tokens == null ? "⚠ CACHE COLD" : `⚠ CACHE COLD: next message re-writes ~${tokensK(tokens)} tokens`,
		);
	}

	pi.on("session_start", (_event, ctx) => refresh(ctx));
	pi.on("agent_settled", (_event, ctx) => refresh(ctx));
	pi.on("session_compact", (_event, ctx) => refresh(ctx));
	pi.on("model_select", (event, ctx) => refresh(ctx, event.model));
	pi.on("session_shutdown", () => {
		refreshSeq++;
		clearTimer();
	});

	pi.on("input", async (event, ctx) => {
		if (!ctx.hasUI) return { action: "continue" };
		const { isSubagentSession } = await loadRoleGuard();
		const subagent = isDelegatedThread() || isSubagentSession(ctx, event.text);
		const isClaudeCode = ctx.model?.provider === "claude-code";
		if (subagent || !isClaudeCode) {
			refreshSeq++;
			clearTimer();
			ctx.ui.setStatus(STATUS_KEY, undefined);
		}
		if (subagent) return { action: "continue" };
		if (
			event.source === "extension" ||
			event.streamingBehavior !== undefined ||
			!ctx.isIdle()
		) {
			return { action: "continue" };
		}
		const coldCache =
			isClaudeCode && !cacheState(ctx.sessionManager.getBranch(), ctx.model!.id, Date.now()).warm;
		const plan = compactPlan(ctx.getContextUsage()?.tokens, coldCache);
		if (!plan) return { action: "continue" };
		if (plan.ask) {
			// Automated wakes aren't watched, so they never wait on the card.
			if (isAutomatedPrompt(event.text)) return { action: "continue" };
			const choice = await ctx.ui.select(plan.title, ["Compact, then send", "Send anyway"]);
			if (choice === "Send anyway") return { action: "continue" };
			if (choice !== "Compact, then send") return { action: "handled" };
		} else {
			ctx.ui.setStatus(STATUS_KEY, plan.title);
		}
		const content = event.images?.length
			? [{ type: "text" as const, text: event.text }, ...event.images]
			: event.text;
		ctx.compact({
			onComplete: () => {
				pi.sendUserMessage(content, { expandPromptTemplates: true });
			},
			onError: (err) => {
				// Send anyway so an automated wake is never lost.
				ctx.ui.setStatus(STATUS_KEY, `⚠ compaction failed: ${err.message}. Sent without compacting.`);
				pi.sendUserMessage(content, { expandPromptTemplates: true });
			},
		});
		return { action: "handled" };
	});
}
