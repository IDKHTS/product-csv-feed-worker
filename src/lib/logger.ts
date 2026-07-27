// ─── Structured JSON Logger ─────────────────────────────────────────
//
// 所有日志输出为单行 JSON，方便 wrangler tail / Cloudflare Logpush 解析。
// 使用方式：
//   import { log } from "./lib/logger";
//   log.info({ event: "shopify_webhook", ok: true, topic });
//   log.error({ event: "emarsys_oauth", error: err.message });

export interface LogEntry {
	event: string;
	level?: "info" | "warn" | "error";
	[key: string]: unknown;
}

function formatEntry(entry: LogEntry, level: "info" | "warn" | "error"): string {
	return JSON.stringify({
		level,
		timestamp: new Date().toISOString(),
		...entry,
	});
}

export const log = {
	info(entry: LogEntry): void {
		console.log(formatEntry(entry, "info"));
	},
	warn(entry: LogEntry): void {
		console.warn(formatEntry(entry, "warn"));
	},
	error(entry: LogEntry): void {
		console.error(formatEntry(entry, "error"));
	},
};
