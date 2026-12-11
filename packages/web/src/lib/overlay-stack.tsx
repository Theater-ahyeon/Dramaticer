import {
	type ReactNode,
	createContext,
	useContext,
	useEffect,
	useMemo,
	useRef,
} from "react";

/**
 * 统一浮层栈与 Esc 优先级调度（D4 + §一）：
 * - 优先级：OverlayStack 栈顶 > 停止生成；
 * - Esc 永不删除写作台已输入的草稿；
 * - Android 返回键仅关闭 OverlayStack 栈顶，永不停止生成。
 */

export type OverlayKind = "modal" | "drawer" | "popover" | "sheet" | "menu";

export interface OverlayEntry {
	readonly id: string;
	readonly kind?: OverlayKind;
	readonly close: () => void;
	readonly dismissOnEsc?: boolean;
}

export type EscapeOutcome = "overlay" | "stop-generation" | "none";

export interface EscapeDispatchOptions {
	readonly isComposing?: boolean;
	readonly isAndroidBack?: boolean;
	readonly onStopGeneration?: () => boolean | undefined;
}

export interface OverlayStackController {
	push(entry: OverlayEntry): () => void;
	remove(id: string): void;
	top(): OverlayEntry | null;
	size(): number;
	ids(): readonly string[];
	handleEscape(options?: EscapeDispatchOptions): EscapeOutcome;
	subscribe(listener: () => void): () => void;
}

export function createOverlayStack(): OverlayStackController {
	const stack: OverlayEntry[] = [];
	const listeners = new Set<() => void>();

	const emit = (): void => {
		for (const listener of listeners) listener();
	};

	const remove = (id: string): void => {
		const idx = stack.findIndex((item) => item.id === id);
		if (idx < 0) return;
		stack.splice(idx, 1);
		emit();
	};

	return {
		push(entry: OverlayEntry): () => void {
			const existing = stack.findIndex((item) => item.id === entry.id);
			if (existing >= 0) {
				stack.splice(existing, 1);
			}
			stack.push(entry);
			emit();
			return () => remove(entry.id);
		},

		remove,

		top(): OverlayEntry | null {
			return stack.length > 0 ? (stack[stack.length - 1] ?? null) : null;
		},

		size(): number {
			return stack.length;
		},

		ids(): readonly string[] {
			return stack.map((item) => item.id);
		},

		handleEscape(options: EscapeDispatchOptions = {}): EscapeOutcome {
			if (options.isComposing === true) return "none";
			for (let i = stack.length - 1; i >= 0; i -= 1) {
				const candidate = stack[i];
				if (candidate !== undefined && candidate.dismissOnEsc !== false) {
					stack.splice(i, 1);
					emit();
					candidate.close();
					return "overlay";
				}
			}
			// §一：Android 返回键只映射到 OverlayStack，永不停止生成。
			if (options.isAndroidBack === true) return "none";
			if (options.onStopGeneration !== undefined) {
				const stopped = options.onStopGeneration();
				if (stopped !== false) return "stop-generation";
			}
			return "none";
		},

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

const OverlayStackContext = createContext<OverlayStackController | null>(null);

export interface OverlayStackProviderProps {
	readonly children: ReactNode;
	readonly active?: boolean;
	readonly controller?: OverlayStackController;
	readonly onStopGeneration?: () => boolean | undefined;
}

export function OverlayStackProvider({
	children,
	active = true,
	controller,
	onStopGeneration,
}: OverlayStackProviderProps) {
	const stack = useMemo(() => controller ?? createOverlayStack(), [controller]);
	const stopRef = useRef(onStopGeneration);
	stopRef.current = onStopGeneration;

	useEffect(() => {
		if (!active) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.code !== "Escape" && event.key !== "Escape") return;
			const composing =
				event.isComposing || event.keyCode === 229 || event.key === "Process";
			const outcome = stack.handleEscape({
				isComposing: composing,
				onStopGeneration: stopRef.current,
			});
			if (outcome !== "none") {
				event.preventDefault();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [active, stack]);

	return (
		<OverlayStackContext.Provider value={stack}>
			{children}
		</OverlayStackContext.Provider>
	);
}

export function useOverlayStack(): OverlayStackController | null {
	return useContext(OverlayStackContext);
}

export interface UseOverlayOptions {
	readonly id: string;
	readonly open: boolean;
	readonly onClose: () => void;
	readonly kind?: OverlayKind;
	readonly dismissOnEsc?: boolean;
}

export function useOverlay({
	id,
	open,
	onClose,
	kind = "modal",
	dismissOnEsc = true,
}: UseOverlayOptions): void {
	const stack = useOverlayStack();
	const closeRef = useRef(onClose);
	closeRef.current = onClose;

	useEffect(() => {
		if (stack === null || !open) return;
		return stack.push({
			id,
			kind,
			dismissOnEsc,
			close: () => closeRef.current(),
		});
	}, [stack, id, open, kind, dismissOnEsc]);
}
