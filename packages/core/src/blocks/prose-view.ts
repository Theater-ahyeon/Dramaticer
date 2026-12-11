import {
	type CanonicalProseViewOptions,
	deriveCanonicalProseView,
} from "../domain/blocks.js";

export {
	CANONICAL_PROSE_BLOCK_NAMES,
	DEFAULT_NON_PROSE_BLOCK_NAMES,
	GENERIC_NON_PROSE_TAG_NAMES,
	type CanonicalProseViewOptions,
	type ExternalBlockAliasRegistration,
	deriveCanonicalProseView,
	isRegisteredExternalBlockTag,
	listRegisteredExternalBlockAliases,
	registerExternalBlockAliases,
	resetExternalBlockAliases,
	unregisterExternalBlockAliases,
} from "../domain/blocks.js";

/** 正文显示派生视图：直接复用核心唯一正文视图（D9 / I8）。 */
export function deriveDisplayProseView(
	raw: string,
	options?: CanonicalProseViewOptions,
): string {
	return deriveCanonicalProseView(raw, options);
}

/** 书摘/阅读导出派生视图：直接复用核心唯一正文视图（D9 / I8）。 */
export function deriveExportProseView(
	raw: string,
	options?: CanonicalProseViewOptions,
): string {
	return deriveCanonicalProseView(raw, options);
}
