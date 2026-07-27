import { describe, it, expect } from "vitest";
import { resolveSecret } from "../../src/lib/shopify";

describe("shopify", () => {
	describe("resolveSecret", () => {
		const secretsJson = JSON.stringify({
			"store-a.myshopify.com": "secret-a",
			"store-b.myshopify.com": "secret-b",
		});

		it("matches by domain from JSON mapping", () => {
			expect(resolveSecret("store-a.myshopify.com", secretsJson)).toBe("secret-a");
			expect(resolveSecret("store-b.myshopify.com", secretsJson)).toBe("secret-b");
		});

		it("falls back to fallbackSecret when domain not in mapping", () => {
			expect(resolveSecret("unknown.myshopify.com", secretsJson, "fallback")).toBe("fallback");
		});

		it("falls back when no secretsJson provided", () => {
			expect(resolveSecret("any.myshopify.com", undefined, "fallback")).toBe("fallback");
		});

		it("returns null when nothing matches", () => {
			expect(resolveSecret("unknown.myshopify.com", secretsJson)).toBeNull();
			expect(resolveSecret("any.myshopify.com")).toBeNull();
		});

		it("handles invalid JSON gracefully", () => {
			expect(resolveSecret("store-a.myshopify.com", "not-json", "fallback")).toBe("fallback");
		});

		it("prefers mapping over fallback", () => {
			// When domain matches in mapping, use mapping value, not fallback
			expect(resolveSecret("store-a.myshopify.com", secretsJson, "fallback")).toBe("secret-a");
		});
	});
});
