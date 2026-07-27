// ─── Customer Data Types & Extraction ───────────────────────────────

export interface CustomerPayload {
	email: string;
	firstName?: string;
	lastName?: string;
	phone?: string;
	optInStatus: number | null;
	region: string | null;
	tags?: string;
	ordersCount?: number;
	acceptsMarketing?: boolean;
	// 来自 default_address 的地址字段
	address?: string;
	city?: string;
	state?: string;
	zip?: string;
	country?: string;
}

export interface CustomerFieldIds {
	EMARSYS_FIELD_OPTIN_ID?: string;
	EMARSYS_FIELD_REGION_ID?: string;
	EMARSYS_FIELD_FIRST_NAME_ID?: string;
	EMARSYS_FIELD_LAST_NAME_ID?: string;
	EMARSYS_FIELD_PHONE_ID?: string;
	EMARSYS_FIELD_ADDRESS_ID?: string;
	EMARSYS_FIELD_CITY_ID?: string;
	EMARSYS_FIELD_STATE_ID?: string;
	EMARSYS_FIELD_ZIP_ID?: string;
	EMARSYS_FIELD_COUNTRY_ID?: string;
	EMARSYS_FIELD_TAGS_ID?: string;
	EMARSYS_FIELD_ORDERS_COUNT_ID?: string;
	EMARSYS_FIELD_ACCEPTS_MARKETING_ID?: string;
	EMARSYS_REGION_BY_SHOP_DOMAIN?: string;
}

/**
 * 从 Shopify 客户 webhook body 提取客户字段。
 * 返回 null 表示缺少 email。
 */
export function extractCustomerPayload(
	webhookBody: Record<string, unknown>,
	shopDomain: string,
	fieldIds: CustomerFieldIds,
): CustomerPayload | null {
	const email =
		typeof webhookBody.email === "string" && webhookBody.email.includes("@")
			? webhookBody.email
			: null;
	if (!email) return null;

	const marketingConsent = webhookBody.email_marketing_consent as
		| { state?: string }
		| undefined;
	const marketingState = marketingConsent?.state ?? null;
	const optInStatus =
		marketingState === "unsubscribed"
			? 2
			: marketingState === "subscribed"
				? 1
				: null;

	const region = inferShopRegion(fieldIds.EMARSYS_REGION_BY_SHOP_DOMAIN, shopDomain);

	// default_address 中的字段
	const defaultAddr = webhookBody.default_address as Record<string, unknown> | undefined;

	// phone: 优先用客户级，没有则用 default_address.phone
	const phone =
		typeof webhookBody.phone === "string" && webhookBody.phone
			? webhookBody.phone
			: typeof defaultAddr?.phone === "string" && defaultAddr.phone
				? defaultAddr.phone
				: undefined;

	// address: address1 + address2 拼接
	const addr1 = typeof defaultAddr?.address1 === "string" ? defaultAddr.address1 : "";
	const addr2 = typeof defaultAddr?.address2 === "string" ? ` ${defaultAddr.address2}` : "";
	const address = addr1 + addr2 || undefined;

	return {
		email,
		firstName: typeof webhookBody.first_name === "string" ? webhookBody.first_name : undefined,
		lastName: typeof webhookBody.last_name === "string" ? webhookBody.last_name : undefined,
		phone,
		optInStatus,
		region,
		tags: typeof webhookBody.tags === "string" ? webhookBody.tags : undefined,
		ordersCount: typeof webhookBody.orders_count === "number" ? webhookBody.orders_count : undefined,
		acceptsMarketing: typeof webhookBody.accepts_marketing === "boolean" ? webhookBody.accepts_marketing : undefined,
		address,
		city: typeof defaultAddr?.city === "string" ? defaultAddr.city : undefined,
		state: typeof defaultAddr?.province === "string" ? defaultAddr.province : undefined,
		zip: typeof defaultAddr?.zip === "string" ? defaultAddr.zip : undefined,
		country: typeof defaultAddr?.country_name === "string" ? defaultAddr.country_name : undefined,
	};
}

/**
 * 将 CustomerPayload 转为 Emarsys contact 字段对象。
 * key 为 Emarsys 字段 ID，value 为字符串。
 */
export function buildCustomerContact(
	customer: CustomerPayload,
	fieldIds: CustomerFieldIds,
): Record<string, unknown> {
	const contact: Record<string, unknown> = { "3": customer.email };

	// 姓名
	if (customer.firstName && fieldIds.EMARSYS_FIELD_FIRST_NAME_ID) {
		contact[fieldIds.EMARSYS_FIELD_FIRST_NAME_ID] = customer.firstName;
	}
	if (customer.lastName && fieldIds.EMARSYS_FIELD_LAST_NAME_ID) {
		contact[fieldIds.EMARSYS_FIELD_LAST_NAME_ID] = customer.lastName;
	}

	// 电话
	if (customer.phone && fieldIds.EMARSYS_FIELD_PHONE_ID) {
		contact[fieldIds.EMARSYS_FIELD_PHONE_ID] = customer.phone;
	}

	// 地址
	if (customer.address && fieldIds.EMARSYS_FIELD_ADDRESS_ID) {
		contact[fieldIds.EMARSYS_FIELD_ADDRESS_ID] = customer.address;
	}
	if (customer.city && fieldIds.EMARSYS_FIELD_CITY_ID) {
		contact[fieldIds.EMARSYS_FIELD_CITY_ID] = customer.city;
	}
	if (customer.state && fieldIds.EMARSYS_FIELD_STATE_ID) {
		contact[fieldIds.EMARSYS_FIELD_STATE_ID] = customer.state;
	}
	if (customer.zip && fieldIds.EMARSYS_FIELD_ZIP_ID) {
		contact[fieldIds.EMARSYS_FIELD_ZIP_ID] = customer.zip;
	}
	if (customer.country && fieldIds.EMARSYS_FIELD_COUNTRY_ID) {
		contact[fieldIds.EMARSYS_FIELD_COUNTRY_ID] = customer.country;
	}

	// Opt-in 状态（1=订阅，2=退订）
	if (fieldIds.EMARSYS_FIELD_OPTIN_ID && customer.optInStatus !== null) {
		contact[fieldIds.EMARSYS_FIELD_OPTIN_ID] = String(customer.optInStatus);
	}

	// Locale（SAP 自定义字段，店铺域名映射）
	if (fieldIds.EMARSYS_FIELD_REGION_ID && customer.region) {
		contact[fieldIds.EMARSYS_FIELD_REGION_ID] = customer.region;
	}

	// 标签
	if (customer.tags && fieldIds.EMARSYS_FIELD_TAGS_ID) {
		contact[fieldIds.EMARSYS_FIELD_TAGS_ID] = customer.tags;
	}

	// 订单数
	if (customer.ordersCount !== undefined && fieldIds.EMARSYS_FIELD_ORDERS_COUNT_ID) {
		contact[fieldIds.EMARSYS_FIELD_ORDERS_COUNT_ID] = String(customer.ordersCount);
	}

	// 接受营销
	if (customer.acceptsMarketing !== undefined && fieldIds.EMARSYS_FIELD_ACCEPTS_MARKETING_ID) {
		contact[fieldIds.EMARSYS_FIELD_ACCEPTS_MARKETING_ID] = customer.acceptsMarketing ? "1" : "0";
	}

	return contact;
}

// ─── Helpers ────────────────────────────────────────────────────────

function inferShopRegion(rawMapping: string | undefined, shopDomain: string): string | null {
	if (!rawMapping) return null;
	try {
		const mapping = JSON.parse(rawMapping) as Record<string, string>;
		return mapping[shopDomain] ?? null;
	} catch {
		return null;
	}
}
