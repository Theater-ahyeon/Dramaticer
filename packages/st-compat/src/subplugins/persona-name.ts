import type { StoryStore } from "@dramaticer/core";

/**
 * 解析当前故事对应的玩家名称，用于 ST 宏 `{{user}}` 与沙箱 `SillyTavern.getContext().name1`。
 * 优先匹配已绑定的人设库名称；其次识别自定义人设里的显式姓名行；均未设置时回退到默认值。
 */
export function resolveStoryUserName(
	store: Pick<StoryStore, "getStorySettings"> &
		Partial<Pick<StoryStore, "listPersonas">>,
	storyId: string,
	fallback = "玩家",
): string {
	const personaText = store.getStorySettings(storyId).persona?.trim() ?? "";
	if (personaText.length === 0) return fallback;
	if (typeof store.listPersonas === "function") {
		const matched = store
			.listPersonas()
			.find((item) => item.description.trim() === personaText);
		if (matched !== undefined && matched.name.trim().length > 0) {
			return matched.name.trim();
		}
	}
	const explicit =
		/^(?:姓名|名字|角色名|称呼|name)\s*[：:]\s*([^\r\n，,。；;]{1,24})/im.exec(
			personaText,
		);
	const captured = explicit?.[1]?.trim();
	if (captured && captured.length > 0) {
		return captured;
	}
	return fallback;
}
