// ─── HTTP Utilities ──────────────────────────────────────────────────

export function jsonResponse(data: unknown, init?: ResponseInit): Response {
	return new Response(JSON.stringify(data), {
		...init,
		headers: {
			"content-type": "application/json; charset=utf-8",
			...(init?.headers ?? {}),
		},
	});
}

export async function fetchJson<T>(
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
