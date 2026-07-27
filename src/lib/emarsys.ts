// ─── Emarsys API ─────────────────────────────────────────────────────

import { textToBase64 } from "./crypto";
import { log } from "./logger";

export interface EmarsysEnv {
	EMARSYS_CLIENT_ID?: string;
	EMARSYS_CLIENT_SECRET?: string;
	EMARSYS_AUTH_URL?: string;
	EMARSYS_CONTACT_URL?: string;
}

export interface UpsertResult {
	action: "created" | "updated";
	email: string;
	contactId?: number;
}

// ─── Token Cache ─────────────────────────────────────────────────────

let cachedToken: string | null = null;
let tokenExpiry = 0; // epoch ms

function clearTokenCache(): void {
	cachedToken = null;
	tokenExpiry = 0;
}

/**
 * 获取 Emarsys OAuth2 access_token。
 * 优先从内存缓存取，过期或强制刷新时重新请求。
 * `expires_in` 由 Emarsys OAuth 响应返回（标准 OAuth2 字段）。
 */
export async function getAccessToken(env: EmarsysEnv, forceRefresh = false): Promise<string> {
	if (!forceRefresh && cachedToken && Date.now() < tokenExpiry) {
		return cachedToken;
	}

	const body = new URLSearchParams({ grant_type: "client_credentials" });
	const auth = "Basic " + textToBase64(`${env.EMARSYS_CLIENT_ID}:${env.EMARSYS_CLIENT_SECRET}`);

	const authUrl = env.EMARSYS_AUTH_URL ?? "https://auth.emarsys.net/oauth2/token";
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15_000);
	try {
		const res = await fetch(authUrl, {
			method: "POST",
			headers: {
				authorization: auth,
				"content-type": "application/x-www-form-urlencoded",
				accept: "application/json",
			},
			body,
			signal: controller.signal,
		});

		if (!res.ok) {
			const text = await res.text().catch(() => "");
			throw new Error(`Emarsys OAuth failed (${res.status}): ${text.slice(0, 500)}`);
		}

		const json = (await res.json()) as { access_token?: string; expires_in?: number };
		if (!json.access_token) throw new Error("Emarsys OAuth missing access_token");

		// expires_in 由 Emarsys 返回（单位：秒），默认 3600s（1 小时）
		cachedToken = json.access_token;
		tokenExpiry = Date.now() + (json.expires_in ?? 3600) * 1000;

		log.info({ event: "emarsys_oauth", ok: true, force: forceRefresh });
		return cachedToken;
	} finally {
		clearTimeout(timer);
	}
}

// ─── Contact Upsert ──────────────────────────────────────────────────

/**
 * Upsert 联系人到 Emarsys。
 * 先 PUT（覆盖 90% 更新场景，1 次调用），不存在再 POST。
 * token 自动管理，401 时自动刷新重试。
 */
export async function emarsysUpsertContact(
	env: EmarsysEnv,
	contact: Record<string, unknown>,
): Promise<UpsertResult> {
	const contactUrl = env.EMARSYS_CONTACT_URL ?? "https://api.emarsys.net/api/v3/contact/";
	const email = contact["3"] as string;

	// 获取 token（走缓存）
	let token = await getAccessToken(env);

	const doUpsert = async (): Promise<UpsertResult> => {
		const putRes = await sendContact(contactUrl, token, "PUT", contact);

		// PUT 返回 401 → token 可能提前失效，刷新后重试一次
		if (putRes.status === 401) throw new TokenExpiredError();

		const putBody = (await putRes.json().catch(() => null)) as Record<string, unknown> | null;

		if (putRes.ok && putBody?.replyCode === 0) {
			const ids = (putBody?.data as Record<string, unknown>)?.ids as number[] | undefined;
			const result: UpsertResult = { action: "updated", email, contactId: ids?.[0] };
			log.info({ event: "emarsys_upsert", ...result, api_reply: putBody });
			return result;
		}

		// PUT 返回 2008（不存在）→ POST 创建
		const isNotFound = putBody?.replyCode !== 0 &&
			JSON.stringify(putBody).includes("2008");

		if (isNotFound) {
			const postRes = await sendContact(contactUrl, token, "POST", contact);

			if (postRes.status === 401) throw new TokenExpiredError();

			const postBody = (await postRes.json().catch(() => null)) as Record<string, unknown> | null;

			if (postRes.ok && postBody?.replyCode === 0) {
				const ids = (postBody?.data as Record<string, unknown>)?.ids as number[] | undefined;
				const result: UpsertResult = { action: "created", email, contactId: ids?.[0] };
				log.info({ event: "emarsys_upsert", ...result, api_reply: postBody });
				return result;
			}

			throw new Error(`Emarsys contact POST failed: ${JSON.stringify(postBody)}`);
		}

		throw new Error(`Emarsys contact PUT failed: ${JSON.stringify(putBody)}`);
	};

	try {
		return await doUpsert();
	} catch (err) {
		if (err instanceof TokenExpiredError) {
			log.info({ event: "emarsys_token_expired", email });
			clearTokenCache();
			token = await getAccessToken(env, true);
			return doUpsert();
		}
		throw err;
	}
}

// ─── Internal ────────────────────────────────────────────────────────

class TokenExpiredError extends Error {
	constructor() { super("token expired"); }
}

async function sendContact(
	url: string,
	accessToken: string,
	method: "POST" | "PUT",
	contact: Record<string, unknown>,
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15_000);
	try {
		return await fetch(url, {
			method,
			headers: {
				authorization: `Bearer ${accessToken}`,
				"content-type": "application/json",
				accept: "application/json",
			},
			body: JSON.stringify({
				key_id: "3",
				contacts: [contact],
			}),
			signal: controller.signal,
		});
	} finally {
		clearTimeout(timer);
	}
}
