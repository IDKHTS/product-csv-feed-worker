// ─── CSV Utilities ───────────────────────────────────────────────────

export type ProductRecord = Record<string, unknown>;

export function escapeCsvValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	const str =
		typeof value === "object"
			? JSON.stringify(value)
			: typeof value === "boolean"
				? value ? "TRUE" : "FALSE"
				: String(value);
	const needsQuotes = /[",\r\n]/.test(str);
	const escaped = str.replace(/"/g, '""');
	return needsQuotes ? `"${escaped}"` : escaped;
}

export function buildColumns(records: ProductRecord[]): string[] {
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

export function toCsv(records: ProductRecord[], columns: string[]): string {
	const header = columns.map(escapeCsvValue).join(",");
	const lines = records.map((r) =>
		columns.map((c) => escapeCsvValue(r[c])).join(","),
	);
	return [header, ...lines].join("\r\n") + "\r\n";
}
