import {
	type ReactNode,
	createContext,
	useContext,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { isImeComposing } from "./ui";

export type OverlayPriority =
	| "stream"
	| "mode"
	| "drawer"
	| "popover"
	| "modal";

const PRIORITY_WEIGHT: Readonly<Record<OverlayPriority, number>> = {
	stream: 5,
	mode: 10,
	drawer: 20,
	popover: 30,
	modal: 40,
};

interface OverlayEntry {
	readonly id: string;
	readonly priority: OverlayPriority;
	readonly seq: number;
	onDismiss: () => void;
}

export interface OverlayStackController {
	register: (
		id: string,
		priority: OverlayPriority,
		onDismiss: () => void,
	) => () => void;
	peekTopPriority: () => OverlayPriority | null;
	dismissTop: () => boolean;
	hasOverlayAtOrAbove: (minPriority: OverlayPriority) => boolean;
	size: () => number;
}

/**
 * 纯函数可测的全局弹栈控制器：
 * 按优先级从高到低（modal > popover > drawer > mode > stream），同级按后入先出（LIFO）单层出栈。
 */
export function createOverlayStack(): OverlayStackController {
	const entries = new Map<string, OverlayEntry>();
	let nextSeq = 1;

	const pickTop = (): OverlayEntry | null => {
		let top: OverlayEntry | null = null;
		for (const entry of entries.values()) {
			if (top === null) {
				top = entry;
				continue;
			}
			const wCur = PRIORITY_WEIGHT[entry.priority];
			const wTop = PRIORITY_WEIGHT[top.priority];
			if (wCur > wTop || (wCur === wTop && entry.seq > top.seq)) {
				top = entry;
			}
		}
		return top;
	};

	return {
		register(id, priority, onDismiss) {
			const existing = entries.get(id);
			if (existing !== undefined && existing.priority === priority) {
				existing.onDismiss = onDismiss;
			} else {
				entries.set(id, { id, priority, seq: nextSeq++, onDismiss });
			}
			return () => {
				entries.delete(id);
			};
		},
		peekTopPriority() {
			return pickTop()?.priority ?? null;
		},
		dismissTop() {
			const top = pickTop();
			if (top === null) return false;
			top.onDismiss();
			return true;
		},
		hasOverlayAtOrAbove(minPriority) {
			const threshold = PRIORITY_WEIGHT[minPriority];
			for (const entry of entries.values()) {
				if (PRIORITY_WEIGHT[entry.priority] >= threshold) return true;
			}
			return false;
		},
		size() {
			return entries.size;
		},
	};
}

const OverlayStackContext = createContext<OverlayStackController | null>(null);

function hasNativeModalDialogOpen(): boolean {
	if (typeof document === "undefined") return false;
	try {
		return document.querySelector("dialog:modal") !== null;
	} catch {
		return false;
	}
}

function hasLegacyScrimModalOpen(): boolean {
	if (typeof document === "undefined") return false;
	return document.querySelector(".scrim:not(.pal-scrim), .image-zoom") !== null;
}

/**
 * 全局统一 Escape 弹栈容器：
 * 取代各组件手写 `document.querySelector(".scrim...")` 猜栈逻辑；若原生 `<dialog:modal>` 打开，让浏览器优先原生关闭。
 */
export function OverlayStackProvider({
	children,
}: {
	readonly children: ReactNode;
}) {
	const stack = useMemo(() => createOverlayStack(), []);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				isImeComposing(event) ||
				event.key !== "Escape"
			) {
				return;
			}
			if (hasNativeModalDialogOpen()) return;
			const topPriority = stack.peekTopPriority();
			if (topPriority === null) return;
			if (topPriority !== "modal" && hasLegacyScrimModalOpen()) {
				return;
			}
			if (stack.dismissTop()) {
				event.preventDefault();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [stack]);

	return (
		<OverlayStackContext.Provider value={stack}>
			{children}
		</OverlayStackContext.Provider>
	);
}

/**
 * 将任意浮层/抽屉/弹窗/模式注册到统一 Escape 弹栈；
 * 脱离 `OverlayStackProvider` 单独渲染（如单测）时自动降级为局部监听。
 */
export function useOverlayEscape(
	id: string,
	active: boolean,
	onDismiss: () => void,
	priority: OverlayPriority = "popover",
): void {
	const stack = useContext(OverlayStackContext);
	const dismissRef = useRef(onDismiss);
	dismissRef.current = onDismiss;

	useEffect(() => {
		if (!active) return;
		if (stack !== null) {
			return stack.register(id, priority, () => dismissRef.current());
		}
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				isImeComposing(event) ||
				event.key !== "Escape"
			) {
				return;
			}
			if (hasNativeModalDialogOpen()) return;
			event.preventDefault();
			dismissRef.current();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [stack, id, active, priority]);
}

export function useOverlayStack(): OverlayStackController | null {
	return useContext(OverlayStackContext);
}
