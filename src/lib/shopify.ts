// ─── Shopify Webhook Verification ───────────────────────────────────

import { base64ToBytes, timingSafeEqualBytes, hmacSha256Base64 } from "./crypto";

export interface WebhookVerifyResult {
	valid: boolean;
	rawBody: Uint8Array;
	error?: string;
}

/**
 * 根据 shopDomain 解析对应的 webhook secret。
 * 优先级：SHOPIFY_WEBHOOK_SECRETS（JSON 映射）> SHOPIFY_WEBHOOK_SECRET（单值兜底）
 */
export function resolveSecret(
	shopDomain: string,
	secretsJson?: string,
	fallbackSecret?: string,
): string | null {
	// 1) 多店铺映射（JSON: {"store1.myshopify.com": "secret1", ...}）
	if (secretsJson) {
		try {
			const mapping = JSON.parse(secretsJson) as Record<string, string>;
			if (mapping[shopDomain]) return mapping[shopDomain];
		} catch {
			// JSON 解析失败，继续尝试 fallback
		}
	}
	// 2) 单店铺兜底
	if (fallbackSecret) return fallbackSecret;
	return null;
}

export async function verifyShopifyWebhook(
	request: Request,
	secret: string,
): Promise<WebhookVerifyResult> {
	const received = request.headers.get("x-shopify-hmac-sha256");
	if (!received) return { valid: false, rawBody: new Uint8Array(), error: "missing hmac header" };

	const rawBody = new Uint8Array(await request.arrayBuffer());
	const expected = await hmacSha256Base64(secret, rawBody);
	const receivedBytes = base64ToBytes(received.trim());
	const expectedBytes = base64ToBytes(expected);

	return {
		valid: timingSafeEqualBytes(receivedBytes, expectedBytes),
		rawBody,
		error: timingSafeEqualBytes(receivedBytes, expectedBytes) ? undefined : "invalid signature",
	};
}
