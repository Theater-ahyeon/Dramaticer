import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";

export interface ToastAction {
	readonly label: string;
	readonly onClick: () => void;
}

export type ToastTrigger = (
	message: string,
	action?: (() => void) | ToastAction,
) => void;

const ToastContext = createContext<ToastTrigger>(() => {});

export function useToast(): ToastTrigger {
	return useContext(ToastContext);
}

export const TOAST_DEFAULT_MS = 3800;
export const TOAST_UNDO_MS = 6000;

export function toastDurationMs(hasUndo: boolean): number {
	return hasUndo ? TOAST_UNDO_MS : TOAST_DEFAULT_MS;
}

/** 轻提示倒计时控制器：带撤销的提示停留 6000 ms，悬停或聚焦时暂停并保留剩余时间。 */
export class ToastCountdown {
	#onExpire: () => void;
	#now: () => number;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#startedAt: number | null = null;
	#remainingMs = 0;
	#hovered = false;
	#focused = false;

	constructor(onExpire: () => void, now: () => number = () => Date.now()) {
		this.#onExpire = onExpire;
		this.#now = now;
	}

	start(
		durationMs: number,
		options?: { readonly preservePause?: boolean },
	): void {
		if (options?.preservePause) {
			if (this.#timer !== null) {
				clearTimeout(this.#timer);
				this.#timer = null;
			}
			this.#startedAt = null;
			this.#remainingMs = Math.max(0, durationMs);
			this.#schedule();
			return;
		}
		this.clear();
		this.#remainingMs = Math.max(0, durationMs);
		this.#schedule();
	}

	setHovered(hovered: boolean): void {
		if (this.#hovered === hovered) return;
		this.#hovered = hovered;
		if (hovered) this.#pause();
		else if (!this.#focused) this.#schedule();
	}

	setFocused(focused: boolean): void {
		if (this.#focused === focused) return;
		this.#focused = focused;
		if (focused) this.#pause();
		else if (!this.#hovered) this.#schedule();
	}

	clear(): void {
		if (this.#timer !== null) {
			clearTimeout(this.#timer);
			this.#timer = null;
		}
		this.#startedAt = null;
		this.#remainingMs = 0;
		this.#hovered = false;
		this.#focused = false;
	}

	get remainingMs(): number {
		if (this.#timer !== null && this.#startedAt !== null) {
			return Math.max(
				0,
				this.#remainingMs - Math.max(0, this.#now() - this.#startedAt),
			);
		}
		return this.#remainingMs;
	}

	get paused(): boolean {
		return this.#hovered || this.#focused;
	}

	#pause(): void {
		if (this.#timer === null) return;
		clearTimeout(this.#timer);
		this.#timer = null;
		if (this.#startedAt !== null) {
			const elapsed = Math.max(0, this.#now() - this.#startedAt);
			this.#remainingMs = Math.max(0, this.#remainingMs - elapsed);
			this.#startedAt = null;
		}
	}

	#schedule(): void {
		if (this.#hovered || this.#focused || this.#timer !== null) return;
		if (this.#remainingMs <= 0) {
			this.#onExpire();
			return;
		}
		this.#startedAt = this.#now();
		this.#timer = setTimeout(() => {
			this.#timer = null;
			this.#startedAt = null;
			this.#remainingMs = 0;
			this.#onExpire();
		}, this.#remainingMs);
	}
}

export const MAX_CONCURRENT_TOASTS = 3;

interface ToastEntry {
	readonly id: number;
	readonly message: string;
	readonly action: ToastAction | null;
	readonly countdown: ToastCountdown;
}

export function ToastProvider({ children }: { readonly children: ReactNode }) {
	const [toasts, setToasts] = useState<readonly ToastEntry[]>([]);
	const toastsRef = useRef<readonly ToastEntry[]>([]);
	const nextIdRef = useRef(1);
	toastsRef.current = toasts;

	const dismiss = useCallback((id: number) => {
		setToasts((prev) => {
			const target = prev.find((item) => item.id === id);
			target?.countdown.clear();
			return prev.filter((item) => item.id !== id);
		});
	}, []);

	useEffect(
		() => () => {
			for (const entry of toastsRef.current) {
				entry.countdown.clear();
			}
		},
		[],
	);

	const show = useCallback<ToastTrigger>(
		(message, action) => {
			const resolved: ToastAction | null =
				action === undefined
					? null
					: typeof action === "function"
						? { label: "撤销", onClick: action }
						: action;
			const duration = toastDurationMs(resolved !== null);

			// 无操作按钮的相同提示就地续期，避免重复堆叠；带撤销按钮的提示允许并存（最多 3 条）防快速连改丢失撤销。
			if (resolved === null) {
				const existing = toastsRef.current.find(
					(item) => item.message === message && item.action === null,
				);
				if (existing !== undefined) {
					existing.countdown.start(duration, { preservePause: true });
					return;
				}
			}

			const id = nextIdRef.current++;
			const countdown = new ToastCountdown(() => dismiss(id));
			countdown.start(duration);
			const entry: ToastEntry = { id, message, action: resolved, countdown };
			setToasts((prev) => {
				const next = [...prev, entry];
				if (next.length <= MAX_CONCURRENT_TOASTS) return next;
				// 优先淘汰最旧的无撤销提示；若全是带撤销提示，则淘汰最早一条。
				const dropIdx = next.findIndex((item) => item.action === null);
				const evictIdx = dropIdx >= 0 ? dropIdx : 0;
				next[evictIdx]?.countdown.clear();
				next.splice(evictIdx, 1);
				return next;
			});
		},
		[dismiss],
	);

	return (
		<ToastContext.Provider value={show}>
			{children}
			{toasts.length === 0 ? null : (
				<div className="toast-stack" aria-live="polite">
					{toasts.map((toast) => (
						<div
							// biome-ignore lint/a11y/useSemanticElements: 提示条里还有撤销按钮，output 元素放不了
							role="status"
							className="toast"
							key={toast.id}
							onMouseEnter={() => toast.countdown.setHovered(true)}
							onMouseLeave={() => toast.countdown.setHovered(false)}
							onFocus={() => toast.countdown.setFocused(true)}
							onBlur={(event) => {
								if (!event.currentTarget.contains(event.relatedTarget)) {
									toast.countdown.setFocused(false);
								}
							}}
						>
							{toast.message}
							{toast.action === null ? null : (
								<button
									type="button"
									onClick={() => {
										toast.countdown.clear();
										toast.action?.onClick();
										dismiss(toast.id);
									}}
								>
									{toast.action.label}
								</button>
							)}
						</div>
					))}
				</div>
			)}
		</ToastContext.Provider>
	);
}
