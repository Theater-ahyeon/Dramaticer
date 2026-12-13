import { parseMvuMessage } from "./ledger.js";
import { applyMvuPatch, parseMvuUpdate } from "./update.js";
import {
	clearMvuSchemas,
	getRegisteredMvuSchema,
	registerMvuSchema,
	unregisterMvuSchema,
	validateAndClampWithZodSchema,
} from "./zod-schema.js";

export * from "./initvar.js";
export * from "./ledger.js";
export * from "./legacy-v1.js";
export * from "./message.js";
export * from "./schema.js";
export * from "./update.js";
export * from "./zod-schema.js";

/** MVU v2/v3 统一运行时门面：支持 Zod Schema 注册、RFC 6902 补丁与受守台账结算。 */
export const Mvu = Object.freeze({
	registerMvuSchema,
	getRegisteredMvuSchema,
	unregisterMvuSchema,
	clearMvuSchemas,
	validateAndClampWithZodSchema,
	parseUpdate: parseMvuUpdate,
	applyPatch: applyMvuPatch,
	parseMessage: parseMvuMessage,
});
