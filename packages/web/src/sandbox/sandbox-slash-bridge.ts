/**
 * 宿主向故事级原卡沙箱转发 STScript `triggerSlash` 的请求/响应协调器。
 * - 使用递增请求 ID 匹配 iframe 回传的 `floor:slash-result`；
 * - 超时或宿主卸载时自动结清所有挂起 Promise，避免调用方永久挂起。
 */
export interface SandboxSlashExecutionResult {
	readonly ok: boolean;
	readonly handledBySandbox: boolean;
	readonly value?: string;
	readonly error?: string;
}

export type SandboxSlashExecutor = (
	command: string,
) => Promise<SandboxSlashExecutionResult>;

interface PendingSlashRequest {
	readonly resolve: (result: SandboxSlashExecutionResult) => void;
	readonly timer: number;
}

const SLASH_TIMEOUT_MS = 15_000;

export function createSandboxSlashDispatcher(
	getFrameWindow: () => Window | null,
) {
	let nextId = 1;
	const pending = new Map<number, PendingSlashRequest>();

	const settle = (id: number, result: SandboxSlashExecutionResult) => {
		const entry = pending.get(id);
		if (!entry) return;
		pending.delete(id);
		window.clearTimeout(entry.timer);
		entry.resolve(result);
	};

	const execute: SandboxSlashExecutor = (command: string) => {
		const target = getFrameWindow();
		if (target === null) {
			return Promise.resolve({
				ok: false,
				handledBySandbox: false,
				error: "故事沙箱窗口尚未就绪",
			});
		}
		const id = nextId++;
		return new Promise<SandboxSlashExecutionResult>((resolve) => {
			const timer = window.setTimeout(() => {
				settle(id, {
					ok: false,
					handledBySandbox: true,
					error: "沙箱 STScript 指令执行超时",
				});
			}, SLASH_TIMEOUT_MS);
			pending.set(id, { resolve, timer });
			target.postMessage({ type: "host:trigger-slash", id, command }, "*");
		});
	};

	const handleResult = (
		id: number,
		ok: boolean,
		value?: string,
		error?: string,
	) => {
		settle(id, {
			ok,
			handledBySandbox: true,
			...(value !== undefined ? { value } : {}),
			...(error !== undefined ? { error } : {}),
		});
	};

	const dispose = () => {
		for (const [id] of [...pending.entries()]) {
			settle(id, {
				ok: false,
				handledBySandbox: true,
				error: "故事沙箱宿主已卸载",
			});
		}
	};

	return { execute, handleResult, dispose };
}
