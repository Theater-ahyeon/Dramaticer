export const DEFAULT_SANDBOX_AVATAR_DATA_URI =
	"data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2064%2064%27%3E%3Crect%20width%3D%2764%27%20height%3D%2764%27%20rx%3D%2732%27%20fill%3D%27%23334155%27%2F%3E%3Ccircle%20cx%3D%2732%27%20cy%3D%2724%27%20r%3D%2712%27%20fill%3D%27%23cbd5e1%27%2F%3E%3Cpath%20d%3D%27M14%2056c2-11%2010-16%2018-16s16%205%2018%2016%27%20fill%3D%27%23cbd5e1%27%2F%3E%3C%2Fsvg%3E";

export function substituteDisplayAvatarMacros(text: string): string {
	return text.replace(
		/\{\{(?:userAvatarPath|charAvatarPath|user_avatar|char_avatar)\}\}/gi,
		DEFAULT_SANDBOX_AVATAR_DATA_URI,
	);
}

/** 将楼层 <style> 内的 vh/dvh/svh 单位改写为宿主同步的 `--TH-viewport-height`，防止 iframe 高度坍塌或无限棘轮增长。 */
export function rewriteVhUnitsInCss(css: string): string {
	return css.replace(
		/(?<![A-Za-z0-9_-])(\d+(?:\.\d+)?|\.\d+)(?:d|s|l)?vh\b/gi,
		"calc(var(--TH-viewport-height, 8.6px) * $1)",
	);
}

const MAX_FLOOR_INLINE_HELPER_SCRIPTS_COUNT = 2;
const MAX_FLOOR_INLINE_HELPER_SCRIPTS_CHARS = 32_768;

/**
 * 仅轻量楼层内联辅助脚本（<=2 个且总长 <=32 KB）随单楼 iframe 运行；
 * 重型故事级 SPA 脚本套件由常驻 StorySandboxHost 单例承载，避免在 N 个楼层里重复加载与污染正文。
 */
export function shouldRunHelperScriptsPerFloor(
	scripts: readonly { readonly content: string }[],
): boolean {
	if (
		scripts.length === 0 ||
		scripts.length > MAX_FLOOR_INLINE_HELPER_SCRIPTS_COUNT
	) {
		return false;
	}
	let totalChars = 0;
	for (const script of scripts) {
		totalChars += script.content.length;
		if (totalChars > MAX_FLOOR_INLINE_HELPER_SCRIPTS_CHARS) return false;
	}
	return true;
}
