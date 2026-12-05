import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export function splitFrontmatter(text: string): {
	readonly data: Record<string, unknown>;
	readonly body: string;
} {
	const normalized = text.replace(/\r\n/g, "\n");
	if (!normalized.startsWith("---\n")) {
		return { data: {}, body: text };
	}
	const endIdx = normalized.indexOf("\n---\n", 3);
	if (endIdx < 0) {
		if (normalized.endsWith("\n---")) {
			const yamlBlock = normalized.slice(4, normalized.length - 4);
			const parsed: unknown = parseYaml(yamlBlock);
			if (
				typeof parsed !== "object" ||
				parsed === null ||
				Array.isArray(parsed)
			) {
				return { data: {}, body: "" };
			}
			return { data: parsed as Record<string, unknown>, body: "" };
		}
		return { data: {}, body: text };
	}
	const yamlBlock = normalized.slice(4, endIdx);
	const body = normalized.slice(endIdx + 5);
	const parsed: unknown = parseYaml(yamlBlock);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { data: {}, body };
	}
	return { data: parsed as Record<string, unknown>, body };
}

export function formatFrontmatter(
	data: Record<string, unknown>,
	body: string,
): string {
	const header = stringifyYaml(data).trimEnd();
	return `---\n${header}\n---\n\n${body}`;
}
