type ProductRecord = Record<string, unknown>;
type AppEnv = Env & {
	// 产品 CSV 的上游数据源（返回 JSON 数组）
	PRODUCTS_SOURCE_URL?: string;
};

function escapeCsvValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	const str =
		typeof value === "object" ? JSON.stringify(value) : typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);
	const needsQuotes = /[",\r\n]/.test(str);
	const escaped = str.replace(/"/g, '""');
	return needsQuotes ? `"${escaped}"` : escaped;
}

function buildColumns(records: ProductRecord[]): string[] {
	if (records.length === 0) return [];
	const seen = new Set<string>();
	const columns: string[] = [];
	for (const key of Object.keys(records[0] ?? {})) {
		if (seen.has(key)) continue;
		seen.add(key);
		columns.push(key);
	}
	const extras = new Set<string>();
	for (const r of records) {
		for (const k of Object.keys(r ?? {})) {
			if (seen.has(k)) continue;
			extras.add(k);
		}
	}
	const extraSorted = Array.from(extras);
	extraSorted.sort();
	columns.push(...extraSorted);
	return columns;
}

function toCsv(records: ProductRecord[], columns: string[]): string {
	const header = columns.map(escapeCsvValue).join(",");
	const lines = records.map((r) =>
		columns.map((c) => escapeCsvValue(r[c])).join(","),
	);
	return [header, ...lines].join("\r\n") + "\r\n";
}

function jsonResponse(data: unknown, init?: ResponseInit): Response {
	return new Response(JSON.stringify(data), {
		...init,
		headers: {
			"content-type": "application/json; charset=utf-8",
			...(init?.headers ?? {}),
		},
	});
}

async function fetchJson<T>(
	url: string,
	init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
	const controller = new AbortController();
	const timeoutMs = init?.timeoutMs ?? 20000;
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, { ...init, signal: controller.signal });
		if (!res.ok) {
			const body = await res.text().catch(() => "");
			throw new Error(`Upstream request failed (${res.status}): ${body.slice(0, 500)}`);
		}
		return (await res.json()) as T;
	} finally {
		clearTimeout(timeout);
	}
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		try {
			const appEnv = env as AppEnv;
			const url = new URL(request.url);

			if (url.pathname === "/health") {
				return jsonResponse({ ok: true });
			}

			if (url.pathname === "/products.csv" && request.method === "GET") {
				const upstreamUrl =
					appEnv.PRODUCTS_SOURCE_URL ??
					"http://n8n.kuaizao.org/webhook/appsmith/export/product";
				const records = await fetchJson<ProductRecord[]>(upstreamUrl);
				if (!Array.isArray(records)) {
					return jsonResponse(
						{ error: "upstream did not return an array" },
						{ status: 502 },
					);
				}

				const columnsFromQuery = url.searchParams.get("columns");
				const columns = columnsFromQuery
					? columnsFromQuery.split(",").map((s) => s.trim()).filter(Boolean)
					: buildColumns(records);

				const csv = toCsv(records, columns);
				const download = url.searchParams.get("download");
				return new Response(csv, {
					headers: {
						"content-type": "text/csv; charset=utf-8",
						"cache-control": "public, max-age=300",
						...(download ? { "content-disposition": `attachment; filename="products.csv"` } : {}),
						"access-control-allow-origin": "*",
					},
				});
			}

			return jsonResponse({ error: "not found" }, { status: 404 });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return jsonResponse({ error: message }, { status: 500 });
		}
	},
} satisfies ExportedHandler<Env>;
