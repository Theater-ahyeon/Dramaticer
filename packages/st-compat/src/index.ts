import { getCoreVersion } from "@dramaticer/core";
import { registerStCompatCoreHooks } from "./block-aliases.js";
import { registerStArchiveImporterHook } from "./st-backup/archive-importer.js";

registerStCompatCoreHooks();
registerStArchiveImporterHook();

export * from "./block-aliases.js";

export {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
export * from "./card-export.js";
export * from "./character-card.js";
export * from "./charx.js";
export * from "./blueprint-export.js";
export * from "./chat/card-prompt.js";
export * from "./chat/character.js";
export * from "./chat/session.js";
export * from "./chat-export.js";
export * from "./chat-import.js";
export * from "./chat-jsonl.js";
export * from "./dramaticer-extension.js";
export * from "./entity-import.js";
export * from "./host-extensions.js";
export * from "./import-audit.js";
export * from "./image-import/index.js";
export * from "./lore-import.js";
export * from "./node-id.js";
export * from "./preset.js";
export * from "./preset-dials.js";
export * from "./regex-classifier.js";
export * from "./runtime/quickjs-sandbox.js";
export * from "./st-backup/index.js";
export * from "./st-content/index.js";
export * from "./st-ejs/index.js";
export * from "./st-mvu/index.js";
export * from "./st-renderer/index.js";
export * from "./subplugins/index.js";
export * from "./state-diff.js";
export * from "./world-info.js";
export * from "./worldbook-classify.js";

export interface CompatInfo {
	readonly format: "sillytavern";
	readonly coreVersion: string;
}

export function getCompatInfo(): CompatInfo {
	const { major, minor, patch } = getCoreVersion();
	return {
		format: "sillytavern",
		coreVersion: `${major}.${minor}.${patch}`,
	};
}
