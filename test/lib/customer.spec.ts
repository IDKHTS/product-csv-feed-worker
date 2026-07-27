import { describe, it, expect } from "vitest";
import {
	extractCustomerPayload,
	buildCustomerContact,
	type CustomerFieldIds,
} from "../../src/lib/customer";

const testFieldIds: CustomerFieldIds = {
	EMARSYS_FIELD_OPTIN_ID: "31",
	EMARSYS_FIELD_REGION_ID: "8062",
	EMARSYS_FIELD_FIRST_NAME_ID: "101",
	EMARSYS_FIELD_LAST_NAME_ID: "102",
	EMARSYS_FIELD_PHONE_ID: "103",
	EMARSYS_FIELD_ADDRESS_ID: "110",
	EMARSYS_FIELD_CITY_ID: "111",
	EMARSYS_FIELD_STATE_ID: "112",
	EMARSYS_FIELD_ZIP_ID: "113",
	EMARSYS_FIELD_COUNTRY_ID: "114",
	EMARSYS_FIELD_TAGS_ID: "104",
	EMARSYS_FIELD_ORDERS_COUNT_ID: "105",
	EMARSYS_FIELD_ACCEPTS_MARKETING_ID: "106",
	EMARSYS_REGION_BY_SHOP_DOMAIN: JSON.stringify({
		"store-eu.myshopify.com": "European Union",
		"store-us.myshopify.com": "United States",
		"store-global.myshopify.com": "Global",
	}),
};

describe("customer", () => {
	describe("extractCustomerPayload", () => {
		it("extracts basic customer fields", () => {
			const body = {
				id: 123,
				email: "test@example.com",
				first_name: "John",
				last_name: "Doe",
			};
			const result = extractCustomerPayload(body, "store-us.myshopify.com", testFieldIds);
			expect(result).not.toBeNull();
			expect(result!.email).toBe("test@example.com");
			expect(result!.firstName).toBe("John");
			expect(result!.lastName).toBe("Doe");
		});

		it("returns null for missing email", () => {
			const body = { id: 123, first_name: "NoEmail" };
			const result = extractCustomerPayload(body, "store-us.myshopify.com", testFieldIds);
			expect(result).toBeNull();
		});

		it("returns null for invalid email (no @)", () => {
			const body = { email: "not-an-email", first_name: "Bad" };
			const result = extractCustomerPayload(body, "store-us.myshopify.com", testFieldIds);
			expect(result).toBeNull();
		});

		it("maps subscribed consent to optInStatus=1", () => {
			const body = {
				email: "sub@example.com",
				email_marketing_consent: { state: "subscribed" },
			};
			const result = extractCustomerPayload(body, "store-us.myshopify.com", testFieldIds);
			expect(result!.optInStatus).toBe(1);
		});

		it("maps unsubscribed consent to optInStatus=2", () => {
			const body = {
				email: "unsub@example.com",
				email_marketing_consent: { state: "unsubscribed" },
			};
			const result = extractCustomerPayload(body, "store-us.myshopify.com", testFieldIds);
			expect(result!.optInStatus).toBe(2);
		});

		it("returns null optInStatus for unknown consent state", () => {
			const body = {
				email: "unknown@example.com",
				email_marketing_consent: { state: "pending" },
			};
			const result = extractCustomerPayload(body, "store-us.myshopify.com", testFieldIds);
			expect(result!.optInStatus).toBeNull();
		});

		it("infers region from shop domain", () => {
			const body = { email: "eu@example.com" };
			const result = extractCustomerPayload(body, "store-eu.myshopify.com", testFieldIds);
			expect(result!.region).toBe("European Union");
		});

		it("returns null region for unknown shop domain", () => {
			const body = { email: "unknown@example.com" };
			const result = extractCustomerPayload(body, "unknown-store.myshopify.com", testFieldIds);
			expect(result!.region).toBeNull();
		});

		it("extracts optional fields (phone, tags, orders_count, accepts_marketing)", () => {
			const body = {
				email: "full@example.com",
				phone: "+1234567890",
				tags: "vip,premium",
				orders_count: 42,
				accepts_marketing: true,
			};
			const result = extractCustomerPayload(body, "store-global.myshopify.com", testFieldIds);
			expect(result!.phone).toBe("+1234567890");
			expect(result!.tags).toBe("vip,premium");
			expect(result!.ordersCount).toBe(42);
			expect(result!.acceptsMarketing).toBe(true);
		});

		it("skips fields of wrong type", () => {
			const body = {
				email: "test@example.com",
				phone: 12345,
				orders_count: "abc",
				accepts_marketing: "yes",
			};
			const result = extractCustomerPayload(body, "store-global.myshopify.com", testFieldIds);
			expect(result!.phone).toBeUndefined();
			expect(result!.ordersCount).toBeUndefined();
			expect(result!.acceptsMarketing).toBeUndefined();
		});

		it("extracts default_address fields", () => {
			const body = {
				email: "addr@example.com",
				phone: null,
				default_address: {
					address1: "123 Main St",
					address2: "Apt 4",
					city: "Ottawa",
					province: "ON",
					zip: "K2P 2L8",
					country_name: "Canada",
					phone: "555-555-5555",
				},
			};
			const result = extractCustomerPayload(body, "store-global.myshopify.com", testFieldIds);
			expect(result!.phone).toBe("555-555-5555");    // 从 default_address 兜底
			expect(result!.address).toBe("123 Main St Apt 4");
			expect(result!.city).toBe("Ottawa");
			expect(result!.state).toBe("ON");
			expect(result!.zip).toBe("K2P 2L8");
			expect(result!.country).toBe("Canada");
		});

		it("prefers top-level phone over default_address.phone", () => {
			const body = {
				email: "addr@example.com",
				phone: "+123456789",
				default_address: { phone: "555-5555" },
			};
			const result = extractCustomerPayload(body, "store-global.myshopify.com", testFieldIds);
			expect(result!.phone).toBe("+123456789");
		});

		it("handles missing default_address gracefully", () => {
			const body = { email: "min@example.com", first_name: "Min" };
			const result = extractCustomerPayload(body, "store-global.myshopify.com", testFieldIds);
			expect(result!.address).toBeUndefined();
			expect(result!.city).toBeUndefined();
			expect(result!.state).toBeUndefined();
			expect(result!.zip).toBeUndefined();
			expect(result!.country).toBeUndefined();
		});
	});

	describe("buildCustomerContact", () => {
		const fullCustomer = {
			email: "test@example.com",
			firstName: "John",
			lastName: "Doe",
			phone: "+1234567890",
			optInStatus: 1,
			region: "United States",
			tags: "vip",
			ordersCount: 10,
			acceptsMarketing: true,
			address: "123 Main St",
			city: "Ottawa",
			state: "ON",
			zip: "K2P 2L8",
			country: "Canada",
		};

		it("builds full contact with all fields", () => {
			const contact = buildCustomerContact(fullCustomer, testFieldIds);
			expect(contact["3"]).toBe("test@example.com");     // email
			expect(contact["101"]).toBe("John");                // first_name
			expect(contact["102"]).toBe("Doe");                 // last_name
			expect(contact["103"]).toBe("+1234567890");         // phone
			expect(contact["110"]).toBe("123 Main St");         // address
			expect(contact["111"]).toBe("Ottawa");              // city
			expect(contact["112"]).toBe("ON");                  // state
			expect(contact["113"]).toBe("K2P 2L8");             // zip
			expect(contact["114"]).toBe("Canada");              // country
			expect(contact["31"]).toBe("1");                    // opt-in
			expect(contact["8062"]).toBe("United States");      // region
			expect(contact["104"]).toBe("vip");                 // tags
			expect(contact["105"]).toBe("10");                  // orders_count
			expect(contact["106"]).toBe("1");                   // accepts_marketing
		});

		it("skips fields when Emarsys field ID is empty", () => {
			const noFieldIds: CustomerFieldIds = {
				EMARSYS_FIELD_OPTIN_ID: "31",
			};
			const contact = buildCustomerContact(fullCustomer, noFieldIds);
			expect(contact["3"]).toBe("test@example.com");
			expect(contact["31"]).toBe("1");
			expect(contact["101"]).toBeUndefined();
			expect(contact["102"]).toBeUndefined();
		});

		it("skips undefined/null fields from customer", () => {
			const minimal = {
				email: "min@example.com",
				optInStatus: null as number | null,
				region: null as string | null,
			};
			const contact = buildCustomerContact(minimal, testFieldIds);
			expect(contact["3"]).toBe("min@example.com");
			expect(contact["31"]).toBeUndefined();
			expect(contact["8062"]).toBeUndefined();
		});

		it("maps acceptsMarketing false to '0'", () => {
			const c = { ...fullCustomer, acceptsMarketing: false };
			const contact = buildCustomerContact(c, testFieldIds);
			expect(contact["106"]).toBe("0");
		});
	});
});
