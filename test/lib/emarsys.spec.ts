import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// 覆盖 emarsysUpsertContact 的 upsert 分支逻辑（mock 全局 fetch，不发起真实请求）。
// 关键回归：Emarsys 对"联系人不存在"返回外层 replyCode 0 + data.errors[email].2008，
// 必须识别为未找到并走 POST 创建，而不是误报 updated。

const EMAIL = "test@example.com";
const TOKEN = "test-token";

function json(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function mockOAuth() {
	return json(200, { access_token: TOKEN, expires_in: 3600 });
}

/**
 * 按 URL/方法路由的 fetch stub，记录每次 emarsys 调用。
 * vitest workers pool 的 runner 内部也会用全局 fetch 通信（URL 非 emarsys），
 * 这里统一返回中性响应，不参与计数，避免污染断言。
 */
function stubFetch(
	route: (url: string, method: string) => Response | Promise<Response>,
): { url: string; method: string }[] {
	const calls: { url: string; method: string }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			if (!url.includes("emarsys.net")) {
				return new Response("ok", { status: 200 });
			}
			calls.push({ url, method });
			return route(url, method);
		}),
	);
	return calls;
}

function env() {
	return { EMARSYS_CLIENT_ID: "test-id", EMARSYS_CLIENT_SECRET: "test-secret" };
}

describe("emarsys", () => {
	beforeEach(() => {
		vi.resetModules(); // 重置模块级 token 缓存，保证测试隔离
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("POST 创建：PUT 报 2008（data.errors 里），应转 POST 并返回 created", async () => {
		const calls = stubFetch((url, method) => {
			if (url.includes("oauth2/token")) return mockOAuth();
			if (method === "PUT") {
				return json(200, {
					replyCode: 0,
					replyText: "OK",
					data: {
						ids: [],
						errors: { [EMAIL]: { "2008": `No contact found with the external id: 3 - ${EMAIL}` } },
					},
				});
			}
			return json(200, { replyCode: 0, replyText: "OK", data: { ids: [12345] } });
		});

		const { emarsysUpsertContact } = await import("../../src/lib/emarsys");
		const result = await emarsysUpsertContact(env(), { "3": EMAIL, "1": "Test" });

		expect(result).toEqual({ action: "created", email: EMAIL, contactId: 12345 });
		// OAuth 也是 POST，计数时按 contact API 的 URL 过滤
		const contactCalls = calls.filter((c) => c.url.includes("api.emarsys.net"));
		expect(contactCalls.filter((c) => c.method === "PUT")).toHaveLength(1);
		expect(contactCalls.filter((c) => c.method === "POST")).toHaveLength(1);
	});

	it("PUT 真正成功（replyCode 0 且无 data.errors）→ updated，且不触发 POST", async () => {
		const calls = stubFetch((url) => {
			if (url.includes("oauth2/token")) return mockOAuth();
			return json(200, { replyCode: 0, replyText: "OK", data: { ids: [999] } });
		});

		const { emarsysUpsertContact } = await import("../../src/lib/emarsys");
		const result = await emarsysUpsertContact(env(), { "3": EMAIL, "1": "Existing" });

		expect(result).toEqual({ action: "updated", email: EMAIL, contactId: 999 });
		expect(calls.filter((c) => c.url.includes("api.emarsys.net") && c.method === "POST")).toHaveLength(0);
	});

	it("PUT 报非 2008 业务错误 → 抛异常，不静默成功", async () => {
		stubFetch((url) => {
			if (url.includes("oauth2/token")) return mockOAuth();
			return json(200, {
				replyCode: 0,
				replyText: "OK",
				data: { ids: [], errors: { [EMAIL]: { "5000": "some business error" } } },
			});
		});

		const { emarsysUpsertContact } = await import("../../src/lib/emarsys");
		await expect(emarsysUpsertContact(env(), { "3": EMAIL })).rejects.toThrow(/PUT failed/);
	});

	it("PUT 返回 401 → 刷新 token 后重试一次成功", async () => {
		let putCount = 0;
		const calls = stubFetch((url, method) => {
			if (url.includes("oauth2/token")) return mockOAuth();
			if (method === "PUT") {
				putCount += 1;
				if (putCount === 1) return new Response("Unauthorized", { status: 401 });
				return json(200, { replyCode: 0, replyText: "OK", data: { ids: [999] } });
			}
			return json(200, {});
		});

		const { emarsysUpsertContact } = await import("../../src/lib/emarsys");
		const result = await emarsysUpsertContact(env(), { "3": EMAIL });

		expect(result.action).toBe("updated");
		// OAuth 调了 2 次（首次 + 强制刷新），PUT 调了 2 次（401 后重试）
		expect(calls.filter((c) => c.url.includes("oauth2/token"))).toHaveLength(2);
		expect(calls.filter((c) => c.url.includes("api.emarsys.net") && c.method === "PUT")).toHaveLength(2);
	});
});
