import {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
import { z } from "zod";
import { type MvuSchemaNode, isMvuValueWithDescription } from "./schema.js";

export const DEFAULT_MVU_SCHEMA_KEY = "default";

export interface MvuSchemaClampRecord {
	readonly path: string;
	readonly before: number;
	readonly after: number;
	readonly min?: number;
	readonly max?: number;
}

export interface MvuZodValidationResult {
	readonly ok: boolean;
	readonly data: JsonObject;
	readonly clamps: readonly MvuSchemaClampRecord[];
	readonly issues: readonly string[];
}

export interface MvuSchemaRegistrationOptions {
	/** 作用域键（如 storyId 或角色卡名），默认 `"default"`。 */
	readonly key?: string;
	/** 是否在越界数值进入 Zod 校验前按 `.min()/.max()` 范围夹紧，默认 true（MVU v3 行为）。 */
	readonly clampRanges?: boolean;
}

export interface RegisteredMvuSchemaEntry {
	readonly key: string;
	readonly schema: z.ZodType;
	readonly clampRanges: boolean;
}

const registeredSchemas = new Map<string, RegisteredMvuSchemaEntry>();

/** 注册 MVU v3 Zod Schema（支持故事/卡级作用域 key，重复注册覆盖同 key）。 */
export function registerMvuSchema(
	schema: z.ZodType,
	options: MvuSchemaRegistrationOptions = {},
): RegisteredMvuSchemaEntry {
	const key =
		typeof options.key === "string" && options.key.trim().length > 0
			? options.key.trim()
			: DEFAULT_MVU_SCHEMA_KEY;
	const entry: RegisteredMvuSchemaEntry = {
		key,
		schema,
		clampRanges: options.clampRanges !== false,
	};
	registeredSchemas.set(key, entry);
	return entry;
}

export function getRegisteredMvuSchema(
	key = DEFAULT_MVU_SCHEMA_KEY,
): RegisteredMvuSchemaEntry | null {
	return registeredSchemas.get(key) ?? null;
}

export function unregisterMvuSchema(key = DEFAULT_MVU_SCHEMA_KEY): boolean {
	return registeredSchemas.delete(key);
}

export function clearMvuSchemas(): void {
	registeredSchemas.clear();
}

interface ZodIntrospectable {
	readonly type?: string;
	readonly minValue?: number | null;
	readonly maxValue?: number | null;
	readonly shape?: Record<string, z.ZodType>;
	readonly element?: z.ZodType;
	readonly valueType?: z.ZodType;
	readonly def?: {
		readonly type?: string;
		readonly items?: readonly z.ZodType[];
		readonly innerType?: z.ZodType;
		readonly in?: z.ZodType;
	};
	unwrap?: () => z.ZodType;
}

function unwrapZodNode(node: z.ZodType): z.ZodType {
	let current: z.ZodType = node;
	for (let depth = 0; depth < 8; depth += 1) {
		const view = current as unknown as ZodIntrospectable;
		const t = view.type ?? view.def?.type;
		if (
			(t === "optional" ||
				t === "nullable" ||
				t === "default" ||
				t === "prefault" ||
				t === "catch" ||
				t === "readonly") &&
			typeof view.unwrap === "function"
		) {
			current = view.unwrap();
			continue;
		}
		if (
			(t === "optional" ||
				t === "nullable" ||
				t === "default" ||
				t === "prefault" ||
				t === "catch" ||
				t === "readonly") &&
			view.def?.innerType !== undefined
		) {
			current = view.def.innerType;
			continue;
		}
		if (t === "pipe" && view.def?.in !== undefined) {
			current = view.def.in;
			continue;
		}
		break;
	}
	return current;
}

function readNumericBounds(node: z.ZodType): {
	readonly min?: number;
	readonly max?: number;
} {
	const view = node as unknown as ZodIntrospectable;
	const min =
		typeof view.minValue === "number" && Number.isFinite(view.minValue)
			? view.minValue
			: undefined;
	const max =
		typeof view.maxValue === "number" && Number.isFinite(view.maxValue)
			? view.maxValue
			: undefined;
	return {
		...(min !== undefined ? { min } : {}),
		...(max !== undefined ? { max } : {}),
	};
}

function clampAndPrepareForZod(
	schema: z.ZodType,
	value: JsonValue,
	path: string,
	clampRanges: boolean,
	clamps: MvuSchemaClampRecord[],
): { readonly preserved: JsonValue; readonly forZod: JsonValue } {
	const inner = unwrapZodNode(schema);
	const view = inner as unknown as ZodIntrospectable;
	const nodeType = view.type ?? view.def?.type;

	// MVU [值, 说明] 二元数组透明适配非数组 Zod 节点：保留说明文字，仅对值做范围夹紧与类型校验。
	if (
		isMvuValueWithDescription(value) &&
		nodeType !== "array" &&
		nodeType !== "tuple"
	) {
		const res = clampAndPrepareForZod(
			inner,
			value[0],
			path,
			clampRanges,
			clamps,
		);
		return {
			preserved: [res.preserved, value[1]],
			forZod: res.forZod,
		};
	}

	if (nodeType === "number") {
		if (typeof value === "number" && Number.isFinite(value) && clampRanges) {
			const bounds = readNumericBounds(inner);
			let next = value;
			if (bounds.min !== undefined && next < bounds.min) next = bounds.min;
			if (bounds.max !== undefined && next > bounds.max) next = bounds.max;
			if (next !== value) {
				clamps.push({
					path: path || "/",
					before: value,
					after: next,
					...(bounds.min !== undefined ? { min: bounds.min } : {}),
					...(bounds.max !== undefined ? { max: bounds.max } : {}),
				});
				return { preserved: next, forZod: next };
			}
		}
		return { preserved: value, forZod: value };
	}

	if (nodeType === "object" && isJsonObject(value) && view.shape) {
		const preserved: JsonObject = {};
		const forZod: JsonObject = {};
		for (const [key, childVal] of Object.entries(value)) {
			const childSchema = view.shape[key];
			if (childSchema === undefined) {
				preserved[key] = childVal;
				forZod[key] = childVal;
				continue;
			}
			const childRes = clampAndPrepareForZod(
				childSchema,
				childVal,
				`${path}/${escapePointer(key)}`,
				clampRanges,
				clamps,
			);
			preserved[key] = childRes.preserved;
			forZod[key] = childRes.forZod;
		}
		return { preserved, forZod };
	}

	if (nodeType === "record" && isJsonObject(value) && view.valueType) {
		const preserved: JsonObject = {};
		const forZod: JsonObject = {};
		for (const [key, childVal] of Object.entries(value)) {
			const childRes = clampAndPrepareForZod(
				view.valueType,
				childVal,
				`${path}/${escapePointer(key)}`,
				clampRanges,
				clamps,
			);
			preserved[key] = childRes.preserved;
			forZod[key] = childRes.forZod;
		}
		return { preserved, forZod };
	}

	if (nodeType === "array" && Array.isArray(value) && view.element) {
		const preserved: JsonValue[] = [];
		const forZod: JsonValue[] = [];
		for (let i = 0; i < value.length; i += 1) {
			const itemRes = clampAndPrepareForZod(
				view.element,
				value[i] as JsonValue,
				`${path}/${i}`,
				clampRanges,
				clamps,
			);
			preserved.push(itemRes.preserved);
			forZod.push(itemRes.forZod);
		}
		return { preserved, forZod };
	}

	if (
		nodeType === "tuple" &&
		Array.isArray(value) &&
		Array.isArray(view.def?.items)
	) {
		const items = view.def.items;
		const preserved: JsonValue[] = [];
		const forZod: JsonValue[] = [];
		for (let i = 0; i < value.length; i += 1) {
			const slotSchema = items[i];
			if (slotSchema === undefined) {
				preserved.push(value[i] as JsonValue);
				forZod.push(value[i] as JsonValue);
			} else {
				const itemRes = clampAndPrepareForZod(
					slotSchema,
					value[i] as JsonValue,
					`${path}/${i}`,
					clampRanges,
					clamps,
				);
				preserved.push(itemRes.preserved);
				forZod.push(itemRes.forZod);
			}
		}
		return { preserved, forZod };
	}

	return { preserved: value, forZod: value };
}

/**
 * 使用真实 `zod@^4.6.7` Schema 执行 MVU v3 范围夹紧与严格类型校验：
 * - 先对有限数值执行 `.min()/.max()` 范围夹紧（返回全部 `clamps` 审计记录）；
 * - 再调用 `schema.safeParse` 执行完整 Zod v4 校验（枚举、正则、refine、必填键等），绝不静默吞错。
 */
export function validateAndClampWithZodSchema(
	schema: z.ZodType,
	value: JsonObject,
	options: { readonly clampRanges?: boolean } = {},
): MvuZodValidationResult {
	const clampRanges = options.clampRanges !== false;
	const clamps: MvuSchemaClampRecord[] = [];
	const prepared = clampAndPrepareForZod(
		schema,
		value,
		"",
		clampRanges,
		clamps,
	);
	const parsed = schema.safeParse(prepared.forZod);
	if (!parsed.success) {
		const issues = parsed.error.issues.map((issue) => {
			const ptr =
				issue.path.length > 0
					? `/${issue.path.map((seg) => escapePointer(String(seg))).join("/")}`
					: "/";
			return `${ptr}: ${issue.message}`;
		});
		return {
			ok: false,
			data: value,
			clamps,
			issues,
		};
	}
	return {
		ok: true,
		data: (isJsonObject(prepared.preserved)
			? prepared.preserved
			: value) as JsonObject,
		clamps,
		issues: [],
	};
}

/** 将 MVU v2 `$meta` 推导出的 `MvuSchemaNode` 编译为等价 `z.ZodType` 以便统一校验。 */
export function compileMvuSchemaNodeToZod(node: MvuSchemaNode): z.ZodType {
	if (node.type === "object") {
		const shape: Record<string, z.ZodType> = {};
		for (const [key, child] of Object.entries(node.properties)) {
			const childZod = compileMvuSchemaNodeToZod(child);
			shape[key] = child.required === false ? childZod.optional() : childZod;
		}
		return node.extensible ? z.looseObject(shape) : z.strictObject(shape);
	}
	if (node.type === "array") {
		return z.array(compileMvuSchemaNodeToZod(node.elementType));
	}
	if (node.type === "string") return z.string();
	if (node.type === "number") return z.number().finite();
	if (node.type === "boolean") return z.boolean();
	return z.unknown();
}

function escapePointer(segment: string): string {
	return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}
