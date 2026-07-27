import { describe, it, expect } from "vitest";
import { textToBase64, base64ToBytes, timingSafeEqualBytes, hmacSha256Base64 } from "../../src/lib/crypto";

describe("crypto", () => {
	describe("textToBase64", () => {
		it("encodes ASCII text", () => {
			expect(textToBase64("hello")).toBe("aGVsbG8=");
		});

		it("encodes with colon separator (Basic auth style)", () => {
			const encoded = textToBase64("user:pass");
			expect(encoded).toBe("dXNlcjpwYXNz");
		});

		it("encodes empty string", () => {
			expect(textToBase64("")).toBe("");
		});
	});

	describe("base64ToBytes", () => {
		it("decodes base64 to bytes", () => {
			const bytes = base64ToBytes("aGVsbG8=");
			expect(new TextDecoder().decode(bytes)).toBe("hello");
		});

		it("round-trips with textToBase64", () => {
			const original = "test-value-123";
			const encoded = textToBase64(original);
			const decoded = new TextDecoder().decode(base64ToBytes(encoded));
			expect(decoded).toBe(original);
		});
	});

	describe("timingSafeEqualBytes", () => {
		it("returns true for equal bytes", () => {
			const a = new Uint8Array([1, 2, 3, 4]);
			const b = new Uint8Array([1, 2, 3, 4]);
			expect(timingSafeEqualBytes(a, b)).toBe(true);
		});

		it("returns false for different bytes", () => {
			const a = new Uint8Array([1, 2, 3, 4]);
			const b = new Uint8Array([1, 2, 3, 5]);
			expect(timingSafeEqualBytes(a, b)).toBe(false);
		});

		it("returns false for different lengths", () => {
			const a = new Uint8Array([1, 2, 3]);
			const b = new Uint8Array([1, 2, 3, 4]);
			expect(timingSafeEqualBytes(a, b)).toBe(false);
		});

		it("returns true for empty arrays", () => {
			expect(timingSafeEqualBytes(new Uint8Array(), new Uint8Array())).toBe(true);
		});
	});

	describe("hmacSha256Base64", () => {
		it("produces consistent HMAC output", async () => {
			const secret = "test-secret";
			const body = new TextEncoder().encode("hello world");
			const sig1 = await hmacSha256Base64(secret, body);
			const sig2 = await hmacSha256Base64(secret, body);
			expect(sig1).toBe(sig2);
			expect(typeof sig1).toBe("string");
			expect(sig1.length).toBeGreaterThan(0);
		});

		it("produces different output for different secrets", async () => {
			const body = new TextEncoder().encode("same body");
			const sigA = await hmacSha256Base64("secret-a", body);
			const sigB = await hmacSha256Base64("secret-b", body);
			expect(sigA).not.toBe(sigB);
		});

		it("produces different output for different bodies", async () => {
			const secret = "test-secret";
			const sigA = await hmacSha256Base64(secret, new TextEncoder().encode("body-a"));
			const sigB = await hmacSha256Base64(secret, new TextEncoder().encode("body-b"));
			expect(sigA).not.toBe(sigB);
		});
	});
});
