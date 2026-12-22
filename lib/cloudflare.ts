import { getCloudflareContext } from "@opennextjs/cloudflare";

// Bindings declared in wrangler.jsonc. Only present when running on Cloudflare.
export interface CloudflareBindings {
	HYPERDRIVE?: { connectionString: string };
}

const CONTEXT_SYMBOL = Symbol.for("__cloudflare-context__");

/**
 * The Cloudflare request context, or null when running under plain Node
 * (Railway, `next build`, `next dev`). Lets the same code run on both hosts
 * while the app is being moved.
 */
export function getCloudflare(): {
	env: CloudflareBindings;
	ctx: object;
} | null {
	// OpenNext sets this global on every request in the Worker. Checking it first
	// avoids a throw-and-catch on every query under Node.
	if (!(globalThis as Record<symbol, unknown>)[CONTEXT_SYMBOL]) return null;
	try {
		const { env, ctx } = getCloudflareContext();
		return { env: env as CloudflareBindings, ctx };
	} catch {
		return null;
	}
}
