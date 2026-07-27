import { log } from "./lib/logger";
import { ProductRecord, buildColumns, toCsv } from "./lib/csv";
import { jsonResponse, fetchJson } from "./lib/http";
import { verifyShopifyWebhook, resolveSecret } from "./lib/shopify";
import { emarsysUpsertContact, getAccessToken } from "./lib/emarsys";
import { extractCustomerPayload, buildCustomerContact, type CustomerFieldIds } from "./lib/customer";

// ─── App Environment ─────────────────────────────────────────────────

type AppEnv = Env &
	CustomerFieldIds & {
		PRODUCTS_SOURCE_URL?: string;
		SHOPIFY_WEBHOOK_SECRET?: string;
		SHOPIFY_WEBHOOK_SECRETS?: string;
		EMARSYS_CLIENT_ID?: string;
		EMARSYS_CLIENT_SECRET?: string;
		EMARSYS_AUTH_URL?: string;
		EMARSYS_CONTACT_URL?: string;
	};

// ─── Route Table ─────────────────────────────────────────────────────

type RouteHandler = (req: Request, env: AppEnv, url: URL) => Promise<Response>;

interface Route {
	method: string;
	pathname: string;
	handler: RouteHandler;
	label: string;
}

// ── Route Handlers ───────────────────────────────────────────────────

/** GET /health — 检查依赖服务状态 */
const handleHealth: RouteHandler = async (_req, env, _url) => {
	const checks: Record<string, string> = {};

	// 1) 上游数据源
	try {
		const upstreamUrl = env.PRODUCTS_SOURCE_URL ?? "http://n8n.kuaizao.org/webhook/appsmith/export/product";
		const controller = new AbortController();
		const t = setTimeout(() => controller.abort(), 5_000);
		await fetch(upstreamUrl, { method: "GET", signal: controller.signal });
		clearTimeout(t);
		checks.upstream = "ok";
	} catch (e) {
		checks.upstream = `unreachable: ${e instanceof Error ? e.message : String(e)}`;
	}

	// 2) Emarsys OAuth
	if (env.EMARSYS_CLIENT_ID && env.EMARSYS_CLIENT_SECRET) {
		try {
			await getAccessToken(env);
			checks.emarsys = "ok";
		} catch (e) {
			checks.emarsys = `auth_failed: ${e instanceof Error ? e.message : String(e)}`;
		}
	} else {
		checks.emarsys = "not_configured";
	}

	const allOk = Object.values(checks).every((v) => v === "ok" || v === "not_configured");
	return jsonResponse({ ok: allOk, checks }, { status: allOk ? 200 : 503 });
};

/** GET /products.csv */
const handleProductsCsv: RouteHandler = async (_req, env, url) => {
	const upstreamUrl =
		env.PRODUCTS_SOURCE_URL ??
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
			...(download
				? { "content-disposition": `attachment; filename="products.csv"` }
				: {}),
			"access-control-allow-origin": "*",
		},
	});
};

/** POST /webhooks/shopify/customers — Shopify 客户 webhook → Emarsys */
const handleShopifyCustomers: RouteHandler = async (req, env, url) => {
	const mode = url.searchParams.get("mode") ?? "";
	const isDryRun = url.searchParams.get("dry_run") === "1";
	const isTestMode = mode === "test" || isDryRun;
	const isInspectMode = mode === "inspect";

	const topic = req.headers.get("x-shopify-topic") ?? "";
	const shopDomain = req.headers.get("x-shopify-shop-domain") ?? "";
		const webhookId = req.headers.get("x-shopify-webhook-id") ?? "";

	// 只处理客户相关 topic
	if (topic !== "customers/create" && topic !== "customers/update") {
		log.info({ event: "shopify_webhook_skip", reason: "unsupported topic", topic });
		return jsonResponse({ ok: true, skipped: true, reason: `unsupported topic: ${topic}` });
	}

	// 解析对应店铺的 webhook secret
	const secret = resolveSecret(
		shopDomain,
		env.SHOPIFY_WEBHOOK_SECRETS,
		env.SHOPIFY_WEBHOOK_SECRET,
	);
	if (!secret) {
		log.warn({
			event: "shopify_webhook_config",
			error: "no webhook secret configured for this shop",
			topic,
			shop_domain: shopDomain,
		});
		return jsonResponse(
			{ error: "no webhook secret configured" },
			{ status: 500 },
		);
	}

	// 验签
	const verify = await verifyShopifyWebhook(req, secret);
	if (!verify.valid) {
		log.warn({
			event: "shopify_webhook_verify",
			error: verify.error ?? "invalid signature",
			topic,
			shop_domain: shopDomain,
		});
		return jsonResponse({ error: "invalid signature" }, { status: 401 });
	}

	const bodyText = new TextDecoder().decode(verify.rawBody);
	let payload: Record<string, unknown>;
		try {
			payload = JSON.parse(bodyText) as Record<string, unknown>;
		} catch {
			return jsonResponse({ error: "invalid JSON body" }, { status: 400 });
		}

	// 提取客户数据
	const customer = extractCustomerPayload(payload, shopDomain, env);
	if (!customer) {
		log.info({
			event: "shopify_webhook_skip",
			reason: "missing email",
			topic,
			shop_domain: shopDomain,
			customer_id: payload?.id ?? null,
		});
		return jsonResponse({ ok: true, skipped: true, reason: "missing email" });
	}

	log.info({
		event: "shopify_webhook_received",
		mode: isInspectMode ? "inspect" : isTestMode ? "test" : "live",
		topic,
		shop_domain: shopDomain,
		webhook_id: webhookId,
		customer_id: payload?.id ?? null,
		email: customer.email,
	});

	// inspect 模式：log 原始 payload + 提取结果，wrangler tail 直接看
	if (isInspectMode) {
		const contact = buildCustomerContact(customer, env);
		log.info({
			event: "shopify_inspect",
			raw_payload: payload,
			extracted: customer,
			emarsys_contact: contact,
		});
		return jsonResponse({
			ok: true,
			verified: true,
			mode: "inspect",
			topic,
			shop_domain: shopDomain,
			raw_payload: payload,
			extracted: customer,
			emarsys_contact: contact,
		});
	}

	// test / dry_run 模式：回显提取结果，不调用 Emarsys
	if (isTestMode) {
		return jsonResponse({
			ok: true,
			verified: true,
			mode: "test",
			topic,
			shop_domain: shopDomain,
			customer_id: payload?.id ?? null,
			extracted: customer,
			emarsys_contact: buildCustomerContact(customer, env),
		});
	}

	// ── 正式模式：同步到 Emarsys ──────────────────────────

	if (!env.EMARSYS_CLIENT_ID || !env.EMARSYS_CLIENT_SECRET) {
		log.error({
			event: "emarsys_config",
			error: "missing EMARSYS_CLIENT_ID/EMARSYS_CLIENT_SECRET",
		});
		return jsonResponse(
			{ error: "missing EMARSYS_CLIENT_ID/EMARSYS_CLIENT_SECRET" },
			{ status: 500 },
		);
	}

	const contact = buildCustomerContact(customer, env);
	const result = await emarsysUpsertContact(env, contact);

	return jsonResponse({ ok: true, action: result.action, email: result.email, contact_id: result.contactId });
};

// ── Route Table ──────────────────────────────────────────────────────

const routes: Route[] = [
	{ method: "GET",  pathname: "/health",                     label: "health",            handler: handleHealth },
	{ method: "GET",  pathname: "/products.csv",               label: "products_csv",      handler: handleProductsCsv },
	{ method: "POST", pathname: "/webhooks/shopify/customers", label: "shopify_customers", handler: handleShopifyCustomers },
];

// ─── Worker Entry ────────────────────────────────────────────────────

export default {
	async fetch(request, env, ctx): Promise<Response> {
		try {
			const appEnv = env as AppEnv;
			const url = new URL(request.url);

			const route = routes.find(
				(r) => r.method === request.method && r.pathname === url.pathname,
			);
			if (route) {
				log.info({ event: "route_match", route: route.label, method: request.method });
				return await route.handler(request, appEnv, url);
			}

			log.info({ event: "route_not_found", method: request.method, pathname: url.pathname });
			return jsonResponse({ error: "not found" }, { status: 404 });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			log.error({ event: "unhandled_error", message });
			return jsonResponse({ error: message }, { status: 500 });
		}
	},
} satisfies ExportedHandler<Env>;
