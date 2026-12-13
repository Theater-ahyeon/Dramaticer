import type { JsonObject } from "../json.js";

export interface LlmJsonSchemaResponseFormat {
	readonly type: "json_schema";
	readonly name: string;
	readonly schema: JsonObject;
	readonly strict?: boolean;
	readonly description?: string;
}

export type LlmResponseFormat = "json_object" | LlmJsonSchemaResponseFormat;

export type LlmToolChoice =
	| "auto"
	| "none"
	| "any"
	| { readonly type: "tool"; readonly name: string };
