/** 复制文本。局域网用 http 打开时浏览器不提供 clipboard，说清原因比抛出 undefined 有用。 */
export async function copyText(text: string): Promise<void> {
	const clipboard = navigator.clipboard;
	if (clipboard === undefined) {
		throw new Error("复制不可用：当前地址不是 HTTPS 或 localhost");
	}
	await clipboard.writeText(text);
}
