import {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
import fastJsonPatch, { type Operation as Rfc6902Op } from "fast-json-patch";
import type { z } from "zod";
import {
	parseLegacyMvuV1Calls,
	resolveMvuMessageVariableMacros,
} from "./legacy-v1.js";
import {
	MVU_PATCH_OPS,
	type MvuParsedUpdate,
	type MvuPatchOp,
	type MvuPatchOperation,
	parseMvuUpdate,
} from "./parser.js";
import {
	MVU_UNSAFE_KEYS,
	type MvuObjectSchemaNode,
	type MvuRootOptions,
	type MvuSchemaNode,
	type MvuState,
	applyMvuTemplate,
	buildMvuNode,
	cloneMvuJson,
	cloneMvuSchema,
	coerceMvuValue,
	isMvuValueWithDescription,
	validateMvuSchemaValue,
} from "./schema.js";
import {
	DEFAULT_MVU_SCHEMA_KEY,
	type MvuSchemaClampRecord,
	getRegisteredMvuSchema,
	validateAndClampWithZodSchema,
} from "./zod-schema.js";

export {
	MVU_PATCH_OPS,
	type MvuParsedUpdate,
	type MvuPatchOp,
	type MvuPatchOperation,
	parseLegacyMvuV1Calls,
	parseMvuUpdate,
	resolveMvuMessageVariableMacros,
};

export interface MvuPatchRejection {
	readonly index: number;
	readonly operation: MvuPatchOperation;
	readonly reason: string;
}

export interface ApplyMvuPatchOptions {
	/** 可选显式 Zod v4 Schema；提供时每条补丁均须通过 Zod 校验与范围夹紧。 */
	readonly zodSchema?: z.ZodType;
	/** 从全局注册表查找已注册 Zod Schema 的键；未显式传 `zodSchema` 时生效。 */
	readonly schemaKey?: string;
	/** 是否对越界有限数值按 Zod `.min()/.max()` 夹紧（默认随注册项或 true）。 */
	readonly clampRanges?: boolean;
}

export interface MvuPatchResult extends MvuState {
	readonly applied: number;
	readonly rejected: readonly MvuPatchRejection[];
	readonly clamps?: readonly MvuSchemaClampRecord[];
}

function resolveEffectiveZodPolicy(options?: ApplyMvuPatchOptions): {
	readonly schema: z.ZodType | null;
	readonly clampRanges: boolean;
} {
	if (options?.zodSchema !== undefined) {
		return {
			schema: options.zodSchema,
			clampRanges: options.clampRanges !== false,
		};
	}
	if (options?.schemaKey !== undefined) {
		const registered = getRegisteredMvuSchema(options.schemaKey);
		if (registered !== null) {
			return {
				schema: registered.schema,
				clampRanges: options.clampRanges ?? registered.clampRanges,
			};
		}
	}
	return { schema: null, clampRanges: options?.clampRanges !== false };
}

/**
 * 基于 `fast-json-patch`（RFC 6902）与可选 `zod`（MVU v3）按顺序执行补丁。
 * 每条操作在隔离副本上执行并校验：支持范围夹紧，失败只拒绝该条并保留前面合法结果，绝不静默吞错。
 */
export function applyMvuPatch(
	state: MvuState,
	operations: readonly MvuPatchOperation[],
	patchOptions?: ApplyMvuPatchOptions,
): MvuPatchResult {
	let data = cloneMvuJson(state.data) as JsonObject;
	let schema = cloneMvuSchema(state.schema);
	const rejected: MvuPatchRejection[] = [];
	const clamps: MvuSchemaClampRecord[] = [];
	const zodPolicy = resolveEffectiveZodPolicy(patchOptions);
	let applied = 0;

	for (const [index, operation] of operations.entries()) {
		let nextData = cloneMvuJson(data) as JsonObject;
		const nextSchema = cloneMvuSchema(schema);
		try {
			applyOperation(nextData, nextSchema, state.options, operation);
			const issues = validateMvuSchemaValue(nextSchema, nextData);
			if (issues.length > 0) {
				throw new Error(issues.join("；"));
			}
			if (zodPolicy.schema !== null) {
				const zodRes = validateAndClampWithZodSchema(
					zodPolicy.schema,
					nextData,
					{ clampRanges: zodPolicy.clampRanges },
				);
				if (!zodRes.ok) {
					throw new Error(`Zod 校验失败：${zodRes.issues.join("；")}`);
				}
				nextData = zodRes.data;
				clamps.push(...zodRes.clamps);
			}
			data = nextData;
			schema = nextSchema;
			applied += 1;
		} catch (error) {
			rejected.push({
				index,
				operation,
				reason: `${operation.path}: ${errorMessage(error)}`,
			});
		}
	}
	return {
		data,
		schema,
		options: state.options,
		applied,
		rejected,
		...(clamps.length > 0 ? { clamps } : {}),
	};
}

function runRfc6902(doc: JsonObject, op: Rfc6902Op): void {
	fastJsonPatch.applyOperation(doc, op, true, true, true);
}

function readByPointerSafe(doc: JsonObject, pointer: string): JsonValue {
	const segments = parsePointer(pointer);
	const { parent, key } = resolveParent(doc, segments);
	return readChild(parent, key);
}

function applyOperation(
	data: JsonObject,
	schema: MvuObjectSchemaNode,
	options: MvuRootOptions,
	operation: MvuPatchOperation,
): void {
	if (operation.op === "move") {
		if (operation.from === undefined) throw new Error("move 缺少 from");
		applyMoveOrCopy(
			data,
			schema,
			options,
			operation.from,
			operation.path,
			true,
		);
		return;
	}
	if (operation.op === "copy") {
		if (operation.from === undefined) throw new Error("copy 缺少 from");
		applyMoveOrCopy(
			data,
			schema,
			options,
			operation.from,
			operation.path,
			false,
		);
		return;
	}
	const segments = parsePointer(operation.path);
	if (segments.length === 0) throw new Error("不支持根路径操作");
	switch (operation.op) {
		case "replace":
			applyReplace(
				data,
				schema,
				options,
				operation.path,
				segments,
				requireValue(operation, "replace"),
			);
			return;
		case "delta":
			applyDelta(data, operation.path, operation.value);
			return;
		case "insert":
		case "add":
			applyInsert(
				data,
				schema,
				options,
				operation.path,
				segments,
				requireValue(operation, operation.op),
			);
			return;
		case "remove":
			applyRemove(data, schema, operation.path, segments);
			return;
		case "test":
			runRfc6902(data, {
				op: "test",
				path: operation.path,
				value: requireValue(operation, "test"),
			});
			return;
		default:
			throw new Error(`未知操作 ${String(operation.op)}`);
	}
}

function requireValue(operation: MvuPatchOperation, label: string): JsonValue {
	if (!Object.hasOwn(operation, "value")) {
		throw new Error(`${label} 缺少 value`);
	}
	return operation.value as JsonValue;
}

function applyReplace(
	data: JsonObject,
	schema: MvuObjectSchemaNode,
	options: MvuRootOptions,
	pointer: string,
	segments: readonly string[],
	value: JsonValue,
): void {
	const target = readByPointerSafe(data, pointer);
	const targetSchema = schemaForPath(schema, segments);
	const next = prepareReplacement(
		target,
		targetSchema,
		value,
		options,
		segments.at(-1) ?? "",
	);
	runRfc6902(data, { op: "replace", path: pointer, value: next });
	updateSchemaAtPath(schema, segments, next);
}

function prepareReplacement(
	target: JsonValue,
	targetSchema: MvuSchemaNode | null,
	value: JsonValue,
	options: MvuRootOptions,
	label: string,
): JsonValue {
	if (isMvuValueWithDescription(target)) {
		const valueSchema =
			targetSchema?.type === "array" ? targetSchema.elementType : targetSchema;
		const coerced = coerceMvuValue(valueSchema, value, label);
		return options.strictSet ? coerced : [coerced, target[1]];
	}
	return coerceMvuValue(targetSchema, value, label);
}

function applyDelta(
	data: JsonObject,
	pointer: string,
	value: JsonValue | undefined,
): void {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error("delta 的 value 必须是数字");
	}
	const target = readByPointerSafe(data, pointer);
	if (isMvuValueWithDescription(target)) {
		if (typeof target[0] !== "number") {
			throw new Error("delta 只能用于数字");
		}
		runRfc6902(data, {
			op: "replace",
			path: pointer,
			value: [target[0] + value, target[1]],
		});
		return;
	}
	if (typeof target !== "number") {
		throw new Error("delta 只能用于数字");
	}
	runRfc6902(data, { op: "replace", path: pointer, value: target + value });
}

function applyInsert(
	data: JsonObject,
	schema: MvuObjectSchemaNode,
	options: MvuRootOptions,
	pointer: string,
	segments: readonly string[],
	value: JsonValue,
): void {
	const { parent, key } = resolveParent(data, segments);
	const parentSchema = schemaForPath(schema, segments.slice(0, -1));
	if (parentSchema === null) throw new Error("找不到上级的变量结构");
	if (
		isMvuValueWithDescription(parent) &&
		!(parentSchema.type === "array" && parentSchema.extensible)
	) {
		throw new Error("对 [值, 说明] 做结构操作必须显式定位到下标");
	}
	if (Array.isArray(parent)) {
		if (parentSchema.type !== "array") throw new Error("上级结构不是数组");
		if (!parentSchema.extensible) {
			throw new Error("数组结构已锁定，不能增删元素");
		}
		const templated = applyMvuTemplate(parentSchema.template, value, options);
		const built = buildMvuNode(templated, false);
		if (parentSchema.elementType.type !== "any") {
			const issues = validateMvuSchemaValue(
				parentSchema.elementType,
				built.data,
			);
			if (issues.length > 0) throw new Error(issues.join("；"));
		}
		if (key !== "-") parseArrayIndex(key, parent.length, true);
		runRfc6902(data, { op: "add", path: pointer, value: built.data });
		return;
	}
	if (isJsonObject(parent)) {
		if (parentSchema.type !== "object") throw new Error("上级结构不是对象");
		const exists = Object.hasOwn(parent, key);
		if (!exists && !parentSchema.extensible) {
			throw new Error(`对象结构已锁定，不能新增键 ${key}`);
		}
		const templated = applyMvuTemplate(parentSchema.template, value, options);
		const built = buildMvuNode(templated, false);
		const previous = parentSchema.properties[key];
		built.schema.required = previous?.required ?? false;
		runRfc6902(data, { op: "add", path: pointer, value: built.data });
		parentSchema.properties[key] = built.schema;
		return;
	}
	throw new Error(`路径段 ${key} 的上级不是对象或数组`);
}

function applyRemove(
	data: JsonObject,
	schema: MvuObjectSchemaNode,
	pointer: string,
	segments: readonly string[],
): void {
	const { parent, key } = resolveParent(data, segments);
	const parentSchema = schemaForPath(schema, segments.slice(0, -1));
	if (parentSchema === null) throw new Error("找不到上级的变量结构");
	if (
		isMvuValueWithDescription(parent) &&
		!(parentSchema.type === "array" && parentSchema.extensible)
	) {
		throw new Error("对 [值, 说明] 做结构操作必须显式定位到下标");
	}
	if (Array.isArray(parent)) {
		if (parentSchema.type !== "array") throw new Error("上级结构不是数组");
		if (!parentSchema.extensible) {
			throw new Error("数组结构已锁定，不能增删元素");
		}
		parseArrayIndex(key, parent.length, false);
		runRfc6902(data, { op: "remove", path: pointer });
		return;
	}
	if (isJsonObject(parent)) {
		if (parentSchema.type !== "object") throw new Error("上级结构不是对象");
		if (!Object.hasOwn(parent, key)) throw new Error(`路径段 ${key} 不存在`);
		if (!parentSchema.extensible) {
			throw new Error(`对象结构已锁定，不能删除键 ${key}`);
		}
		if (parentSchema.properties[key]?.required === true) {
			throw new Error(`键 ${key} 是必填项`);
		}
		runRfc6902(data, { op: "remove", path: pointer });
		delete parentSchema.properties[key];
		return;
	}
	throw new Error(`路径段 ${key} 的上级不是对象或数组`);
}

function applyMoveOrCopy(
	data: JsonObject,
	schema: MvuObjectSchemaNode,
	options: MvuRootOptions,
	from: string,
	to: string,
	removeSource: boolean,
): void {
	const source = parsePointer(from);
	const target = parsePointer(to);
	const label = removeSource ? "move" : "copy";
	if (source.length === 0 || target.length === 0) {
		throw new Error(`${label} 不支持根路径`);
	}
	if (removeSource && isPathPrefix(source, target)) {
		throw new Error("move 的目标不能在源路径之下");
	}
	const value = cloneMvuJson(readByPointerSafe(data, from));
	if (removeSource) applyRemove(data, schema, from, source);
	applyInsert(data, schema, options, to, target, value);
}

function isPathPrefix(
	prefix: readonly string[],
	value: readonly string[],
): boolean {
	if (prefix.length >= value.length) return false;
	return prefix.every((segment, index) => segment === value[index]);
}

function updateSchemaAtPath(
	schema: MvuObjectSchemaNode,
	segments: readonly string[],
	value: JsonValue,
): void {
	const previous = schemaForPath(schema, segments);
	const built = buildMvuNode(value, false);
	built.schema.required = previous?.required;
	setSchemaAtPath(schema, segments, 0, built.schema);
}

function setSchemaAtPath(
	node: MvuSchemaNode,
	segments: readonly string[],
	index: number,
	next: MvuSchemaNode,
): void {
	if (index >= segments.length) return;
	const segment = segments[index] as string;
	const last = index === segments.length - 1;
	if (node.type === "object") {
		if (last) {
			node.properties[segment] = next;
			return;
		}
		const child = node.properties[segment];
		if (child === undefined) {
			throw new Error(`找不到路径段 ${segment} 的变量结构`);
		}
		setSchemaAtPath(child, segments, index + 1, next);
		return;
	}
	if (node.type === "array") {
		if (last) {
			node.elementType = next;
			return;
		}
		setSchemaAtPath(node.elementType, segments, index + 1, next);
		return;
	}
	throw new Error(`路径段 ${segment} 的上级没有子结构`);
}

function schemaForPath(
	schema: MvuObjectSchemaNode,
	segments: readonly string[],
): MvuSchemaNode | null {
	let node: MvuSchemaNode = schema;
	for (const segment of segments) {
		if (node.type === "object") {
			const child: MvuSchemaNode | undefined = node.properties[segment];
			if (child === undefined) return null;
			node = child;
			continue;
		}
		if (node.type === "array") {
			node = node.elementType;
			continue;
		}
		return null;
	}
	return node;
}

function resolveParent(
	root: JsonObject,
	segments: readonly string[],
): { parent: JsonValue; key: string } {
	let current: JsonValue = root;
	for (const segment of segments.slice(0, -1)) {
		current = readChild(current, segment);
	}
	const key = segments.at(-1);
	if (key === undefined) throw new Error("路径不能为空");
	return { parent: current, key };
}

function readChild(container: JsonValue, key: string): JsonValue {
	if (Array.isArray(container)) {
		const index = parseArrayIndex(key, container.length, false);
		return container[index] as JsonValue;
	}
	if (isJsonObject(container)) {
		if (!Object.hasOwn(container, key)) {
			throw new Error(`路径段 ${key} 不存在`);
		}
		return container[key] as JsonValue;
	}
	throw new Error(`路径段 ${key} 的上级不是对象或数组`);
}

function parseArrayIndex(
	key: string,
	length: number,
	allowEnd: boolean,
): number {
	if (!/^\d+$/.test(key)) throw new Error(`数组下标 ${key} 必须是数字`);
	const index = Number(key);
	if (
		!Number.isSafeInteger(index) ||
		(allowEnd ? index > length : index >= length)
	) {
		throw new Error(`数组下标 ${key} 越界`);
	}
	return index;
}

function parsePointer(pointer: string): string[] {
	if (!pointer.startsWith("/")) {
		throw new Error(`路径 ${JSON.stringify(pointer)} 必须以 / 开头`);
	}
	const segments = pointer
		.slice(1)
		.split("/")
		.map((segment) => fastJsonPatch.unescapePathComponent(segment));
	for (const segment of segments) {
		if (MVU_UNSAFE_KEYS.includes(segment)) {
			throw new Error(`路径不能使用键 ${segment}`);
		}
	}
	return segments;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export { DEFAULT_MVU_SCHEMA_KEY };
