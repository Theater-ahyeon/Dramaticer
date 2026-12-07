import { assertPlainObject, rejectUnknownKeys } from "../json.js";
import {
	type BlockContextStrategy,
	type BlockDisplayStrategy,
	assertBlockContextStrategy,
} from "./blocks.js";
import {
	type ContextSegment,
	type ContextTemplate,
	type ContextTemplateDeepTurn,
	assertContextTemplate,
	assertContextTemplateDeepTurn,
	isContextSlotName,
	parseContextCondition,
} from "./context.js";
import {
	type BlockRendererPayload,
	FLOOR_RENDERER_TEXT_LIMIT,
	type FloorRendererPayload,
	readDeclarativeNonEmptyString,
	readDeclarativeOptionalNumber,
} from "./declarative-plugins.js";
import { assertSandboxBridgeCapabilities } from "./extensions.js";
import {
	assertAllowedStatePrefixes,
	parseFloorRendererPattern,
} from "./sandbox.js";

const BLOCK_NAME_PATTERN = /[<>/\s]/;

export function parseContextTemplatePayload(
	value: unknown,
	path: string,
): ContextTemplate {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["id", "segments", "deepTurn"], path);
	const id = readDeclarativeNonEmptyString(object.id, `${path}.id`);
	if (!Array.isArray(object.segments) || object.segments.length === 0) {
		throw new Error(`${path}.segments 必须是非空数组`);
	}
	const segments = object.segments.map((item, index) =>
		parseContextSegment(item, `${path}.segments[${index}]`),
	);
	const template: {
		id: string;
		segments: readonly ContextSegment[];
		deepTurn?: ContextTemplateDeepTurn;
	} = { id, segments };
	if (object.deepTurn !== undefined) {
		template.deepTurn = parseDeepTurn(object.deepTurn, id, `${path}.deepTurn`);
	}
	assertContextTemplate(template);
	return template;
}

function parseContextSegment(value: unknown, path: string): ContextSegment {
	const object = assertPlainObject(value, path);
	const kind = object.kind;
	if (kind === "static") {
		rejectUnknownKeys(object, ["id", "kind", "text", "priority", "when"], path);
		const priority = readDeclarativeOptionalNumber(
			object.priority,
			`${path}.priority`,
		);
		const when =
			object.when === undefined
				? undefined
				: parseContextCondition(object.when, `${path}.when`);
		return {
			id: readDeclarativeNonEmptyString(object.id, `${path}.id`),
			kind: "static",
			text: readDeclarativeNonEmptyString(object.text, `${path}.text`),
			...(priority === undefined ? {} : { priority }),
			...(when === undefined ? {} : { when }),
		};
	}
	if (kind === "slot") {
		rejectUnknownKeys(object, ["id", "kind", "slot", "priority", "when"], path);
		const slot = object.slot;
		if (typeof slot !== "string" || !isContextSlotName(slot)) {
			throw new Error(`${path}.slot 不是合法槽位：${String(slot)}`);
		}
		const priority = readDeclarativeOptionalNumber(
			object.priority,
			`${path}.priority`,
		);
		const when =
			object.when === undefined
				? undefined
				: parseContextCondition(object.when, `${path}.when`);
		return {
			id: readDeclarativeNonEmptyString(object.id, `${path}.id`),
			kind: "slot",
			slot,
			...(priority === undefined ? {} : { priority }),
			...(when === undefined ? {} : { when }),
		};
	}
	throw new Error(`${path}.kind 必须是 static 或 slot`);
}

function parseDeepTurn(
	value: unknown,
	templateId: string,
	path: string,
): ContextTemplateDeepTurn {
	const object = assertPlainObject(value, path);
	assertContextTemplateDeepTurn(object, templateId);
	const deepTurn: {
		tools?: readonly string[];
		maxToolCalls?: number;
		maxDurationMs?: number;
		notesEnabled?: boolean;
	} = {};
	if (object.tools !== undefined) {
		deepTurn.tools = (object.tools as unknown[]).map((item, index) => {
			if (typeof item !== "string" || item.trim().length === 0) {
				throw new Error(`${path}.tools[${index}] 必须是非空字符串`);
			}
			return item;
		});
	}
	if (object.maxToolCalls !== undefined) {
		deepTurn.maxToolCalls = object.maxToolCalls as number;
	}
	if (object.maxDurationMs !== undefined) {
		deepTurn.maxDurationMs = object.maxDurationMs as number;
	}
	if (object.notesEnabled !== undefined) {
		deepTurn.notesEnabled = object.notesEnabled as boolean;
	}
	return deepTurn;
}

export function parseBlockRendererPayload(
	value: unknown,
	path: string,
): BlockRendererPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["block", "display", "context"], path);
	const block = readDeclarativeNonEmptyString(object.block, `${path}.block`);
	if (BLOCK_NAME_PATTERN.test(block)) {
		throw new Error(`${path}.block 不能包含 '<'、'>'、'/' 或空白`);
	}
	return {
		block,
		display: parseBlockDisplay(object.display, `${path}.display`),
		context: parseBlockContext(object.context, `${path}.context`),
	};
}

export function parseBlockDisplay(
	value: unknown,
	path: string,
): BlockDisplayStrategy {
	const object = assertPlainObject(value, path);
	const kind = object.kind;
	if (kind === "html") {
		rejectUnknownKeys(object, ["kind", "template"], path);
		return {
			kind: "html",
			template: readDeclarativeNonEmptyString(
				object.template,
				`${path}.template`,
			),
		};
	}
	if (kind === "native") {
		rejectUnknownKeys(object, ["kind", "component"], path);
		return {
			kind: "native",
			component: readDeclarativeNonEmptyString(
				object.component,
				`${path}.component`,
			),
		};
	}
	if (kind === "hidden") {
		rejectUnknownKeys(object, ["kind"], path);
		return { kind: "hidden" };
	}
	throw new Error(`${path}.kind 必须是 html、native 或 hidden`);
}

export function parseBlockContext(
	value: unknown,
	path: string,
): BlockContextStrategy {
	const object = assertPlainObject(value, path);
	const kind = object.kind;
	if (kind === "keep-depth") {
		rejectUnknownKeys(object, ["kind", "depth"], path);
		const depth = object.depth;
		if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1) {
			throw new Error(`${path}.depth 必须是正整数`);
		}
		const context: BlockContextStrategy = { kind, depth };
		assertBlockContextStrategy(context, path);
		return context;
	}
	if (kind === "keep" || kind === "drop" || kind === "compress") {
		rejectUnknownKeys(object, ["kind"], path);
		const context: BlockContextStrategy = { kind };
		assertBlockContextStrategy(context, path);
		return context;
	}
	throw new Error(`${path}.kind 必须是 keep、drop、keep-depth 或 compress`);
}

export function parseFloorRendererPayload(
	value: unknown,
	path: string,
): FloorRendererPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(
		object,
		[
			"id",
			"name",
			"blockTypes",
			"patterns",
			"permissions",
			"allowedStatePrefixes",
			"template",
			"script",
			"style",
		],
		path,
	);
	const id =
		object.id === undefined
			? ""
			: readDeclarativeNonEmptyString(object.id, `${path}.id`);
	if (id.length > 200) throw new Error(`${path}.id 不能超过 200 个字符`);
	const name = readDeclarativeNonEmptyString(object.name, `${path}.name`);
	const blockTypes = parseStringList(
		object.blockTypes,
		`${path}.blockTypes`,
		(item) => {
			if (BLOCK_NAME_PATTERN.test(item)) {
				throw new Error(`${path}.blockTypes 不能包含 '<'、'>'、'/' 或空白`);
			}
		},
	);
	const patterns = parseStringList(
		object.patterns,
		`${path}.patterns`,
		(item) => {
			if (item.length > 1_000) {
				throw new Error(`${path}.patterns 里的正则不能超过 1000 个字符`);
			}
			parseFloorRendererPattern(item);
		},
	);
	if (blockTypes.length === 0 && patterns.length === 0) {
		throw new Error(`${path} 至少要声明 blockTypes 或 patterns`);
	}
	const template = readBoundedText(object.template, `${path}.template`);
	const script =
		object.script === undefined || object.script === null
			? undefined
			: readBoundedText(object.script, `${path}.script`);
	const style =
		object.style === undefined || object.style === null
			? undefined
			: readBoundedText(object.style, `${path}.style`);
	const allowedStatePrefixes = assertAllowedStatePrefixes(
		object.allowedStatePrefixes,
		`${path}.allowedStatePrefixes`,
	);
	return {
		id,
		name,
		blockTypes,
		patterns,
		permissions: assertSandboxBridgeCapabilities(
			object.permissions,
			`${path}.permissions`,
		),
		...(allowedStatePrefixes === undefined ? {} : { allowedStatePrefixes }),
		template,
		...(script === undefined ? {} : { script }),
		...(style === undefined ? {} : { style }),
	};
}

function parseStringList(
	value: unknown,
	path: string,
	assertItem: (value: string) => void,
): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${path} 必须是数组`);
	}
	const seen = new Set<string>();
	return value.map((item, index) => {
		if (typeof item !== "string" || item.trim().length === 0) {
			throw new Error(`${path}[${index}] 必须是非空字符串`);
		}
		assertItem(item);
		if (seen.has(item)) throw new Error(`${path} 重复出现：${item}`);
		seen.add(item);
		return item;
	});
}

/** 渲染器的模板、脚本与样式都有长度上限，避免一行声明撑爆存储。 */
function readBoundedText(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new Error(`${path} 必须是字符串`);
	}
	if (value.length > FLOOR_RENDERER_TEXT_LIMIT) {
		throw new Error(`${path} 不能超过 ${FLOOR_RENDERER_TEXT_LIMIT} 个字符`);
	}
	return value;
}
