import {
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerOwner,
	translateLedgerSegment,
} from "@dramaticer/core/ledger-labels";

function stripQuotes(raw: string): string {
	const trimmed = raw.trim();
	if (
		trimmed.length >= 2 &&
		((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
			(trimmed.startsWith("'") && trimmed.endsWith("'")))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

export function localizeFieldName(field: string): string {
	const clean = field.trim();
	const fromCore = translateLedgerField(clean);
	return fromCore !== clean ? fromCore : clean;
}

export function localizeSegmentName(segment: string): string {
	const clean = segment.trim();
	const fromCore = translateLedgerSegment(clean);
	if (fromCore !== clean) return fromCore;
	const viaField = translateLedgerField(clean);
	return viaField !== clean ? viaField : clean;
}

export function localizeOwnerPath(path: readonly string[]): string {
	const translated = translateLedgerOwner(path);
	return translated
		.split(" · ")
		.map((part) => localizeSegmentName(part))
		.join(" · ");
}

export function localizeSingleToken(raw: string): string {
	const unquoted = stripQuotes(raw);
	const fromCore = translateLedgerDisplayValue(unquoted);
	if (typeof fromCore === "string" && fromCore !== unquoted) {
		return fromCore;
	}
	return raw;
}

export function localizeDisplayValue(value: unknown): unknown {
	if (typeof value === "boolean") {
		return value ? "是" : "否";
	}
	if (typeof value === "string") {
		const unquoted = stripQuotes(value);
		const direct = localizeSingleToken(unquoted);
		if (direct !== unquoted) return direct;
		if (/^[A-Za-z_]+(?:\s*[,，、/·]\s*[A-Za-z_]+)+$/.test(unquoted)) {
			const parts = unquoted.split(/\s*([,，、/·])\s*/);
			const translated = parts
				.map((part, idx) => (idx % 2 === 1 ? "、" : localizeSingleToken(part)))
				.join("");
			if (translated !== unquoted) return translated;
		}
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => localizeDisplayValue(item));
	}
	return translateLedgerDisplayValue(value);
}

/** 将「字段：值」形式的记忆语句与局面摘要彻底中文化，绝不泄露裸英文内部枚举值；自由叙事里的时刻/网址/引语保持原样。 */
export function localizeStatementLine(text: string): string {
	const trimmed = text.trim();
	const sep = trimmed.search(/[：:]/);
	if (sep <= 0) {
		return localizeSingleToken(trimmed);
	}
	const key = trimmed.slice(0, sep).trim();
	const val = trimmed.slice(sep + 1).trim();
	// 跳过时间戳（如 20:30）、协议（http://）与带引号叙事对话，避免破坏自由文本。
	if (/^\d+$/.test(key) || /^https?$/i.test(key)) {
		return trimmed;
	}
	const mappedKey = localizeFieldName(key);
	const mappedVal = String(localizeDisplayValue(val));
	if (mappedKey === key && mappedVal === val) {
		return trimmed;
	}
	return `${mappedKey}：${mappedVal}`;
}

/** 将多行或标点拼接的记事正文（如「现在」里的 `protagonist，lead。` 或 `tier：lead；roleInStory：protagonist`）逐段中文化。 */
export function localizeMemoryParagraph(text: string): string {
	if (text.trim() === "") return text;
	return text
		.split("\n")
		.map((line) =>
			line
				.split(/([；;，,、·。])/)
				.map((part, idx) => {
					if (idx % 2 === 1) return part;
					const leading = part.match(/^\s*/)?.[0] ?? "";
					const trailing = part.match(/\s*$/)?.[0] ?? "";
					const core = part.trim();
					if (core === "") return part;
					return `${leading}${localizeStatementLine(core)}${trailing}`;
				})
				.join(""),
		)
		.join("\n");
}
