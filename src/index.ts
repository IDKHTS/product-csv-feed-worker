/**
 * Welcome to Cloudflare Workers! This is your first worker.
 *
 * - Run `npm run dev` in your terminal to start a development server
 * - Open a browser tab at http://localhost:8787/ to see your worker in action
 * - Run `npm run deploy` to publish your worker
 *
 * Bind resources to your worker in `wrangler.jsonc`. After adding bindings, a type definition for the
 * `Env` object can be regenerated with `npm run cf-typegen`.
 *
 * Learn more at https://developers.cloudflare.com/workers/
 */

type ProductRecord = Record<string, unknown>;
type AppEnv = Env & {
	// 产品 CSV 的上游数据源（返回 JSON 数组），默认指向你给的 n8n URL
	PRODUCTS_SOURCE_URL?: string;

	// Shopify webhook 验签用的 secret（注意：Shopify 的 HMAC 是用“App 的 client secret”计算的）
	SHOPIFY_WEBHOOK_SECRET?: string;

	// Emarsys OAuth2（client_credentials）用的 client_id / client_secret
	EMARSYS_CLIENT_ID?: string;
	EMARSYS_CLIENT_SECRET?: string;

	// Emarsys endpoint（一般无需改）
	EMARSYS_AUTH_URL?: string;
	EMARSYS_CONTACT_URL?: string;
	EMARSYS_EVENT_TRIGGER_BASE_URL?: string;

	// Emarsys External Event 的 eventId（用于触发自动化/事务邮件）
	EMARSYS_ORDER_EVENT_ID?: string;

	// 下面两个是你 n8n 里用到的字段 id（可按你们 Emarsys 账号实际字段调整）
	EMARSYS_FIELD_OPTIN_ID?: string;
	EMARSYS_FIELD_REGION_ID?: string;

	// Shopify 店铺域名 -> Emarsys 地区字段值 的映射（JSON 字符串）
	EMARSYS_REGION_BY_SHOP_DOMAIN?: string;
};

function textToBase64(text: string): string {
	// HTTP Basic Auth 需要 base64(username:password)，在 Worker 里用 Web API 自己实现
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
	// Shopify 的 x-shopify-hmac-sha256 是 base64 字符串，比较前先转成 bytes
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
	// 防止时序攻击：避免用普通字符串比较（虽然这里风险不高，但这是标准做法）
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

async function hmacSha256Base64(secret: string, bodyBytes: Uint8Array): Promise<string> {
	// 按 Shopify 规范：HMAC-SHA256(secret, raw_body_bytes) 然后 base64 输出
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, bodyBytes);
	const bytes = new Uint8Array(sig);
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

function escapeCsvValue(value: unknown): string {
	// CSV 输出需要处理：
	// - null/undefined -> 空
	// - 对象 -> JSON 字符串（避免 [object Object]）
	// - 布尔值 -> TRUE/FALSE（更贴近你上游数据）
	// - 含逗号/引号/换行 -> 用双引号包裹，并把内部双引号转义为 ""
	if (value === null || value === undefined) return "";
	const str =
		typeof value === "object" ? JSON.stringify(value) : typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);
	const needsQuotes = /[",\r\n]/.test(str);
	const escaped = str.replace(/"/g, '""');
	return needsQuotes ? `"${escaped}"` : escaped;
}

function buildColumns(records: ProductRecord[]): string[] {
	// 生成 CSV 列顺序：
	// - 优先用第一条记录的字段顺序（更符合业务直觉）
	// - 其余记录新增字段再按字母排序追加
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
	// Worker 没有 axios，这里用 fetch + 超时封装一层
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

async function verifyShopifyWebhook(
	request: Request,
	secret: string,
): Promise<{ valid: boolean; rawBody: Uint8Array; error?: string }> {
	// Shopify webhook 校验关键点：必须用“原始请求体字节”（raw body）
	// 任何 JSON.parse 再 stringify 都会导致验签失败
	const received = request.headers.get("x-shopify-hmac-sha256");
	if (!received) return { valid: false, rawBody: new Uint8Array(), error: "missing hmac header" };
	const rawBody = new Uint8Array(await request.arrayBuffer());
	const expected = await hmacSha256Base64(secret, rawBody);
	const receivedBytes = base64ToBytes(received.trim());
	const expectedBytes = base64ToBytes(expected);
	return { valid: timingSafeEqualBytes(receivedBytes, expectedBytes), rawBody };
}

async function getEmarsysAccessToken(env: AppEnv): Promise<string> {
	// Emarsys OAuth2 client_credentials：
	// POST https://auth.emarsys.net/oauth2/token
	// Authorization: Basic base64(client_id:client_secret)
	const body = new URLSearchParams({ grant_type: "client_credentials" });
	const auth = "Basic " + textToBase64(`${env.EMARSYS_CLIENT_ID}:${env.EMARSYS_CLIENT_SECRET}`);

	const authUrl = env.EMARSYS_AUTH_URL ?? "https://auth.emarsys.net/oauth2/token";
	const res = await fetch(authUrl, {
		method: "POST",
		headers: {
			authorization: auth,
			"content-type": "application/x-www-form-urlencoded",
			accept: "application/json",
		},
		body,
	});

	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`Emarsys OAuth failed (${res.status}): ${text.slice(0, 500)}`);
	}

	const json = (await res.json()) as { access_token?: string };
	if (!json.access_token) throw new Error("Emarsys OAuth missing access_token");
	return json.access_token;
}

function inferShopRegion(env: AppEnv, shopDomain: string): string | null {
	// 从 wrangler vars 里读一个 JSON 字符串映射：shop domain -> region 文案
	// 例如：snapmaker-eu.myshopify.com -> European Union
	const raw = env.EMARSYS_REGION_BY_SHOP_DOMAIN;
	if (!raw) return null;
	try {
		const mapping = JSON.parse(raw) as Record<string, string>;
		return mapping[shopDomain] ?? null;
	} catch {
		return null;
	}
}

async function emarsysUpsertContact(
	env: AppEnv,
	accessToken: string,
	email: string,
	optInStatus: number | null,
	shopRegion: string | null,
): Promise<void> {
	// 对照你 n8n 逻辑：
	// - key_id=3 表示用 email 做唯一键
	// - 字段 31：opt-in 状态（1=订阅，2=退订；按你 n8n 的写法）
	// - 字段 8062：地区（Global / United States / European Union）
	const optInFieldId = env.EMARSYS_FIELD_OPTIN_ID ?? "31";
	const regionFieldId = env.EMARSYS_FIELD_REGION_ID ?? "8062";

	const contact: Record<string, unknown> = { "3": email };
	if (optInStatus !== null) contact[optInFieldId] = String(optInStatus);
	if (shopRegion) contact[regionFieldId] = shopRegion;

	const payload = {
		key_id: "3",
		contacts: [contact],
	};

	const contactUrl = env.EMARSYS_CONTACT_URL ?? "https://api.emarsys.net/api/v3/contact/";
	const res = await fetch(contactUrl, {
		method: "PUT",
		headers: {
			authorization: `Bearer ${accessToken}`,
			"content-type": "application/json",
			accept: "application/json",
		},
		body: JSON.stringify(payload),
	});
	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`Emarsys contact upsert failed (${res.status}): ${text.slice(0, 500)}`);
	}
}

async function emarsysTriggerExternalEvent(
	env: AppEnv,
	accessToken: string,
	eventId: string,
	email: string,
	data: Record<string, unknown>,
): Promise<void> {
	// 触发 Emarsys External Event：
	// POST /event/{eventId}/trigger
	// payload: { key_id: "3", external_id: "<email>", data: {...} }
	const payload = {
		key_id: "3",
		external_id: email,
		data,
	};

	const base = env.EMARSYS_EVENT_TRIGGER_BASE_URL ?? "https://api.emarsys.net/api/v3";
	const res = await fetch(`${base}/event/${encodeURIComponent(eventId)}/trigger`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${accessToken}`,
			"content-type": "application/json",
			accept: "application/json",
		},
		body: JSON.stringify(payload),
	});
	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`Emarsys event trigger failed (${res.status}): ${text.slice(0, 500)}`);
	}
}

function pickOrderEventData(order: any): Record<string, unknown> {
	// 这里把 Shopify 的订单对象裁剪成“够用且稳定”的字段集合，
	// 避免把整个订单原样塞进 data 导致 payload 过大/字段杂乱
	const safeString = (v: unknown) => (v === null || v === undefined ? "" : String(v));

	const lineItems = Array.isArray(order?.line_items)
		? order.line_items.map((li: any) => ({
				sku: safeString(li?.sku),
				name: safeString(li?.name),
				price: li?.price ?? null,
				quantity: li?.quantity ?? null,
			}))
		: [];

	return {
		order_id: safeString(order?.id),
		order_name: safeString(order?.name),
		email: safeString(order?.email),
		currency: safeString(order?.currency),
		total_price: safeString(order?.total_price),
		financial_status: safeString(order?.financial_status),
		fulfillment_status: safeString(order?.fulfillment_status),
		processed_at: safeString(order?.processed_at),
		line_items: lineItems,
	};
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
				// 这个接口给 Emarsys 拉取：返回 text/csv
				// 实际数据来自上游 JSON（默认是你给的 n8n /export/product）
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

			if (url.pathname === "/webhooks/shopify" && request.method === "POST") {
				// Shopify Webhook 入口：先验签，再把订单同步到 Emarsys
				// 测试模式：只验签 + 回显关键信息，不调用 Emarsys
				// 用法：POST /webhooks/shopify?mode=test  或  POST /webhooks/shopify?dry_run=1
				const isTestMode =
					url.searchParams.get("mode") === "test" ||
					url.searchParams.get("dry_run") === "1";

				const topic = request.headers.get("x-shopify-topic") ?? "";
				const shopDomain = request.headers.get("x-shopify-shop-domain") ?? "";

				if (!appEnv.SHOPIFY_WEBHOOK_SECRET) {
					console.log(
						JSON.stringify({
							event: "shopify_webhook",
							ok: false,
							error: "missing SHOPIFY_WEBHOOK_SECRET",
							topic,
							shop_domain: shopDomain,
						}),
					);
					return jsonResponse({ error: "missing SHOPIFY_WEBHOOK_SECRET" }, { status: 500 });
				}

				const verify = await verifyShopifyWebhook(request, appEnv.SHOPIFY_WEBHOOK_SECRET);
				if (!verify.valid) {
					console.log(
						JSON.stringify({
							event: "shopify_webhook",
							ok: false,
							error: "invalid signature",
							topic,
							shop_domain: shopDomain,
						}),
					);
					return jsonResponse({ error: "invalid signature" }, { status: 401 });
				}

				const bodyText = new TextDecoder().decode(verify.rawBody);
				const payload = JSON.parse(bodyText) as any;

				// 订单对象一般在 payload.email 或 payload.customer.email
				const email = payload?.email ?? payload?.customer?.email ?? null;
				if (!email) {
					console.log(
						JSON.stringify({
							event: "shopify_webhook",
							ok: true,
							skipped: true,
							reason: "missing email",
							topic,
							shop_domain: shopDomain,
							order_id: payload?.id ?? null,
							order_name: payload?.name ?? null,
						}),
					);
					return jsonResponse({ ok: true, skipped: true, reason: "missing email" });
				}
				console.log(
					JSON.stringify({
						event: "shopify_webhook",
						ok: true,
						test_mode: isTestMode,
						topic,
						shop_domain: shopDomain,
						order_id: payload?.id ?? null,
						order_name: payload?.name ?? null,
					}),
				);

				if (isTestMode) {
					return jsonResponse({
						ok: true,
						verified: true,
						test_mode: true,
						topic,
						shop_domain: shopDomain,
						order_id: payload?.id ?? null,
						order_name: payload?.name ?? null,
					});
				}

				if (!appEnv.EMARSYS_CLIENT_ID || !appEnv.EMARSYS_CLIENT_SECRET) {
					return jsonResponse(
						{ error: "missing EMARSYS_CLIENT_ID/EMARSYS_CLIENT_SECRET" },
						{ status: 500 },
					);
				}

				// 把 Shopify 的营销订阅状态映射到 Emarsys 字段（同你 n8n 写法：unsubscribed -> 2）
				const marketingState = payload?.customer?.email_marketing_consent?.state ?? null;
				const optInStatus =
					marketingState === "unsubscribed" ? 2 : marketingState ? 1 : null;
				const region = inferShopRegion(appEnv, shopDomain);

				// 1) 确保 contact 存在/更新字段
				const accessToken = await getEmarsysAccessToken(appEnv);
				await emarsysUpsertContact(appEnv, accessToken, email, optInStatus, region);

				// 2) 触发 external event（需要你在 Emarsys 后台先建好 event，并把 id 配到环境变量）
				const eventId = appEnv.EMARSYS_ORDER_EVENT_ID;
				if (!eventId) {
					return jsonResponse(
						{ ok: true, skipped: true, reason: "missing EMARSYS_ORDER_EVENT_ID" },
						{ status: 202 },
					);
				}

				const eventData = {
					...pickOrderEventData(payload),
					shop_domain: shopDomain,
					topic,
				};

				await emarsysTriggerExternalEvent(appEnv, accessToken, eventId, email, eventData);

				return jsonResponse({ ok: true });
			}

			return jsonResponse({ error: "not found" }, { status: 404 });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return jsonResponse({ error: message }, { status: 500 });
		}
	},
} satisfies ExportedHandler<Env>;
