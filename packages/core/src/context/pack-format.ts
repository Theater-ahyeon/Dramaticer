import { createHash } from "node:crypto";
import type { ChatProfile } from "../chat/profile.js";
import {
	CONTEXT_PACK_VERSION,
	type ContextPack,
	type ContextPackAssembled,
	type ContextPackLedgerSnapshot,
	type ContextPackPayload,
	type ContextPackReferences,
	type NewContextPackInput,
	assertContextPackPayload,
	parseContextPackPayload,
	serializeContextPackPayload,
} from "../domain/context-pack.js";
import type { ContextSlotProviders } from "./assembler.js";
import type { ContextSlotName, ContextTemplate } from "./template.js";

export {
	CONTEXT_PACK_VERSION,
	type ContextPack,
	type ContextPackAssembled,
	type ContextPackLedgerSnapshot,
	type ContextPackPayload,
	type ContextPackReferences,
	type NewContextPackInput,
	assertContextPackPayload,
	parseContextPackPayload,
	serializeContextPackPayload,
};

export interface ContextPackFingerprintInput {
	readonly template: ContextTemplate;
	readonly budgetTokens: number;
	readonly profile: ChatProfile;
	readonly providers: ContextSlotProviders | undefined;
	/** 本轮临时开关；不同的临时开关不复用同一个包。 */
	readonly featureOverrides?: Readonly<Record<string, unknown>> | null;
	/** 本轮推进档位；原著窗口在推进时给的内容不同，不能复用旧包。 */
	readonly directorPush?: string | null;
	/** 故事世界书 O(1) 单调修订号（story_kv.context.lore_revision）。 */
	readonly loreRevision?: number;
	/** 故事写作选项/条目/剥离标签 O(1) 单调修订号（story_kv.context.writing_revision）。 */
	readonly writingRevision?: number;
	/** 故事滚动历史归档 O(1) 单调修订号（story_kv.context.rolling_revision）。 */
	readonly rollingRevision?: number;
	/** 故事世界图谱 O(1) 单调修订号（story_kv.context.codex_revision）。 */
	readonly codexRevision?: number;
	/** 故事插件作用域 O(1) 单调修订号（story_kv.plugins.scope_revision）。 */
	readonly pluginsScopeRevision?: number;
}

/**
 * 槽位配置指纹：按槽位名排序，带上各提供者声明的 `packKey`。
 * 没有声明 packKey 的提供者只按槽位名区分。
 */
function providerKeys(
	providers: ContextSlotProviders | undefined,
): readonly (readonly [string, string | null])[] {
	if (providers === undefined) return [];
	const names = Object.keys(providers).sort();
	return names.map((name) => [
		name,
		providers[name as ContextSlotName]?.packKey ?? null,
	]);
}

function sortedEntries(
	value: Readonly<Record<string, unknown>>,
): readonly (readonly [string, unknown])[] {
	return Object.keys(value)
		.sort()
		.map((key) => [key, value[key]]);
}

/** 组装输入的稳定指纹；同一节点只在指纹一致时复用旧包。 */
export function contextPackFingerprint(
	input: ContextPackFingerprintInput,
): string {
	const serialised = JSON.stringify({
		template: input.template,
		budgetTokens: input.budgetTokens,
		profile: input.profile,
		providers: providerKeys(input.providers),
		...(input.featureOverrides === undefined ||
		input.featureOverrides === null ||
		Object.keys(input.featureOverrides).length === 0
			? {}
			: { featureOverrides: sortedEntries(input.featureOverrides) }),
		directorPush: input.directorPush ?? null,
		loreRevision: input.loreRevision ?? 0,
		writingRevision: input.writingRevision ?? 0,
		rollingRevision: input.rollingRevision ?? 0,
		codexRevision: input.codexRevision ?? 0,
		pluginsScopeRevision: input.pluginsScopeRevision ?? 0,
	});
	return createHash("sha256").update(serialised).digest("hex");
}
