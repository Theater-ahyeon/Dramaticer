import { afterEach } from "vitest";

// 在测试调用 vi.useFakeTimers() 之前捕获原生定时函数。
// Vitest worker 通过 birpc 向主进程上报 onTaskUpdate（默认 60 秒超时）；
// 连续多个同步 SQLite / 纯微任务用例会持续占满事件循环导致 RPC 回包超时，
// 在每个用例结束后让出一次 macrotask 即可让 worker 及时处理 RPC 响应。
const nativeSetImmediate =
	typeof globalThis.setImmediate === "function"
		? globalThis.setImmediate.bind(globalThis)
		: null;
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);

afterEach(
	() =>
		new Promise<void>((resolve) => {
			if (nativeSetImmediate !== null) {
				nativeSetImmediate(resolve);
			} else {
				nativeSetTimeout(resolve, 0);
			}
		}),
);
