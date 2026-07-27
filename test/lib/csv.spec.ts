import { describe, it, expect } from "vitest";
import { escapeCsvValue, buildColumns, toCsv } from "../../src/lib/csv";

describe("csv", () => {
	describe("escapeCsvValue", () => {
		it("returns empty for null", () => {
			expect(escapeCsvValue(null)).toBe("");
		});

		it("returns empty for undefined", () => {
			expect(escapeCsvValue(undefined)).toBe("");
		});

		it("returns string as-is for simple values", () => {
			expect(escapeCsvValue("hello")).toBe("hello");
		});

		it("returns string for numbers", () => {
			expect(escapeCsvValue(123)).toBe("123");
		});

		it("returns TRUE/FALSE for booleans", () => {
			expect(escapeCsvValue(true)).toBe("TRUE");
			expect(escapeCsvValue(false)).toBe("FALSE");
		});

		it("wraps value with comma in quotes", () => {
			const result = escapeCsvValue("a,b");
			expect(result).toBe('"a,b"');
		});

		it("escapes internal double quotes", () => {
			const result = escapeCsvValue('say "hi"');
			expect(result).toBe('"say ""hi"""');
		});

		it("wraps value with newline in quotes", () => {
			const result = escapeCsvValue("line1\nline2");
			expect(result).toBe('"line1\nline2"');
		});

		it("JSON stringifies objects", () => {
			// JSON.stringify({a:1}) → '{"a":1}' → 含 { } " : , 等特殊字符，需要双引号包裹+内部引号转义
			expect(escapeCsvValue({ a: 1 })).toBe('"{""a"":1}"');
		});
	});

	describe("buildColumns", () => {
		it("returns empty for no records", () => {
			expect(buildColumns([])).toEqual([]);
		});

		it("uses first record keys in order", () => {
			const records = [{ name: "A", price: 10, stock: 5 }];
			expect(buildColumns(records)).toEqual(["name", "price", "stock"]);
		});

		it("appends new keys from later records sorted", () => {
			const records = [
				{ a: 1, b: 2 },
				{ b: 3, c: 4, d: 5 },
			];
			expect(buildColumns(records)).toEqual(["a", "b", "c", "d"]);
		});

		it("deduplicates across records", () => {
			const records = [
				{ x: 1 },
				{ x: 2, y: 3 },
				{ x: 4, y: 5 },
			];
			expect(buildColumns(records)).toEqual(["x", "y"]);
		});
	});

	describe("toCsv", () => {
		it("produces header-only for empty records", () => {
			const csv = toCsv([], ["name", "price"]);
			expect(csv).toBe("name,price\r\n");
		});

		it("produces correct CSV with data", () => {
			const records = [
				{ name: "Item1", price: 10 },
				{ name: "Item2", price: 20 },
			];
			const csv = toCsv(records, ["name", "price"]);
			expect(csv).toBe("name,price\r\nItem1,10\r\nItem2,20\r\n");
		});

		it("handles null and boolean values", () => {
			const records = [{ a: null, b: true, c: "hello" }];
			const csv = toCsv(records, ["a", "b", "c"]);
			expect(csv).toBe("a,b,c\r\n,TRUE,hello\r\n");
		});
	});
});
