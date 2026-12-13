import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// happy-dom 将 globalThis.Audio 定义为只读 getter；设为可写以兼容尚未迁移的旧测试恢复 globalThis。
const audioDesc = Object.getOwnPropertyDescriptor(globalThis, "Audio");
if (audioDesc?.configurable) {
	Object.defineProperty(globalThis, "Audio", {
		value: (globalThis as { Audio?: unknown }).Audio,
		writable: true,
		configurable: true,
		enumerable: audioDesc.enumerable ?? false,
	});
}

// happy-dom 无排版引擎，其 IntersectionObserver 永不触发 isIntersecting；
// 按 useNearViewport 契约设为 undefined，确保沙箱 iframe 在测试环境默认直出。
if ("IntersectionObserver" in globalThis) {
	Object.defineProperty(globalThis, "IntersectionObserver", {
		value: undefined,
		writable: true,
		configurable: true,
	});
}

afterEach(() => {
	cleanup();
	try {
		globalThis.localStorage?.clear();
		globalThis.sessionStorage?.clear();
	} catch {
		// 忽略部分旧测试替换 mock storage 后的清理异常
	}
});
