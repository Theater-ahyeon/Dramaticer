import {
	type ImportAuditWarning,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";
import { discoverStHelperScripts } from "../st-renderer/helper-scripts.js";
import { worldInfoFromCharacterBook } from "../world-info.js";

const XIAOBAIX_PATTERN =
	/\b(xiaobaix[-_]?tasks?|xb[-_]?tasks?|registerTask|scheduled_tasks)\b/i;

function collectTaskNames(value: JsonValue, out: string[]): void {
	if (Array.isArray(value)) {
		for (const item of value) collectTaskNames(item, out);
		return;
	}
	if (isJsonObject(value)) {
		const name =
			typeof value.name === "string"
				? value.name.trim()
				: typeof value.title === "string"
					? value.title.trim()
					: typeof value.id === "string"
						? value.id.trim()
						: "";
		if (name.length > 0) out.push(name);
	}
}

/**
 * 扫描角色卡扩展字段、助手脚本与内嵌世界书中的 `xiaobaix-tasks` 定时任务定义。
 * 兼容导入层静态保留这些定义但不自动执行，返回需要提示用户的导入体检警告。
 */
export function detectXiaobaixTasks(
	card: StCharacterCard,
): ImportAuditWarning | null {
	const itemNames: string[] = [];
	const pushUnique = (name: string): void => {
		const clean = name.trim();
		if (clean.length > 0 && !itemNames.includes(clean)) {
			itemNames.push(clean);
		}
	};

	const rawExtensions = card.extensions;
	const taskKeys = ["xiaobaix", "xiaobaix_tasks", "xiaobaix-tasks", "xb_tasks"];
	for (const key of taskKeys) {
		const val = rawExtensions[key];
		if (val === undefined || val === null) continue;
		if (isJsonObject(val) && val.tasks !== undefined) {
			collectTaskNames(val.tasks, itemNames);
		} else {
			collectTaskNames(val, itemNames);
		}
		if (itemNames.length === 0) pushUnique(key);
	}

	const topRaw = card.raw;
	for (const key of taskKeys) {
		const val = topRaw[key];
		if (val !== undefined && val !== null) {
			collectTaskNames(val, itemNames);
			if (itemNames.length === 0) pushUnique(key);
		}
	}

	try {
		for (const script of discoverStHelperScripts(card)) {
			const hay = `${script.id}\n${script.name}\n${script.type}\n${script.info}\n${script.content}`;
			if (XIAOBAIX_PATTERN.test(hay)) {
				pushUnique(script.name || script.id);
			}
		}
	} catch {
		// 助手脚本格式错误由正式导入流程校验，这里只做静态任务扫描。
	}

	if (card.characterBook !== null) {
		try {
			const book = worldInfoFromCharacterBook(card.characterBook, card.name);
			for (const entry of book.entries) {
				const hay = `${entry.comment}\n${entry.keys.join(",")}\n${entry.content}`;
				if (XIAOBAIX_PATTERN.test(hay)) {
					pushUnique(entry.comment || entry.keys[0] || entry.sourceKey);
				}
			}
		} catch {
			// 忽略畸形世界书，交给主解析流程报错。
		}
	}

	if (itemNames.length === 0) return null;

	return {
		code: "xiaobaix-tasks-not-executed",
		severity: "warning",
		title: "检测到未自动执行的定时任务（xiaobaix-tasks）",
		message:
			"角色卡携带小白 X 定时任务定义。为保障叙事事实一致与费用可控，这些任务仅在导入资产中静态保留，不会在后台自动触发执行。",
		itemNames,
	};
}
