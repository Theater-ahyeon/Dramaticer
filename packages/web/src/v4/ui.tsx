import { formatLocalizedLedgerError } from "@dramaticer/core/ledger-labels";
import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { Link, type LinkProps, useNavigate } from "react-router-dom";
import { api } from "../api";
import { reducedMotion, travel } from "./stage";

/** 故事级接口的路径前缀。 */
export function sp(storyId: string, rest = ""): string {
	return `/api/stories/${encodeURIComponent(storyId)}${rest}`;
}

export function errorText(error: unknown): string {
	const raw = error instanceof Error ? error.message : String(error);
	return formatLocalizedLedgerError(raw);
}

/** 判断当前键盘事件是否处于中文等输入法组合态（兼容 Safari / Windows 拼音 keyCode 229）。 */
export function isImeComposing(event: {
	readonly key: string;
	readonly keyCode?: number;
	readonly nativeEvent?: {
		readonly isComposing?: boolean;
		readonly keyCode?: number;
	};
}): boolean {
	return (
		event.nativeEvent?.isComposing === true ||
		event.nativeEvent?.keyCode === 229 ||
		event.keyCode === 229 ||
		event.key === "Process"
	);
}

/** 读一份数据；`reload` 重新读取，读取失败时保留上一次的数据；`resetKey` 变化时立即清掉旧数据防跨故事闪现。 */
export function useLoad<T>(
	load: () => Promise<T>,
	deps: readonly unknown[],
	options?: { readonly resetKey?: unknown },
): {
	data: T | null;
	error: string | null;
	loading: boolean;
	reload: () => Promise<void>;
} {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [tick, setTick] = useState(0);
	const loader = useRef(load);
	loader.current = load;
	const waiters = useRef<(() => void)[]>([]);
	const hasResetKey = options !== undefined && "resetKey" in options;
	const prevResetKeyRef = useRef<unknown>(options?.resetKey);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 依赖由调用方给出
	useEffect(() => {
		let active = true;
		if (hasResetKey && !Object.is(prevResetKeyRef.current, options?.resetKey)) {
			prevResetKeyRef.current = options?.resetKey;
			setData(null);
			setError(null);
		}
		setLoading(true);
		loader
			.current()
			.then((value) => {
				if (!active) return;
				setData(value);
				setError(null);
				setLoading(false);
			})
			.catch((value: unknown) => {
				if (!active) return;
				setError(errorText(value));
				setLoading(false);
			})
			.finally(() => {
				if (!active) return;
				const pending = waiters.current.splice(0);
				for (const done of pending) done();
			});
		return () => {
			active = false;
		};
	}, [...deps, tick]);
	const reload = useCallback(
		() =>
			new Promise<void>((resolve) => {
				waiters.current.push(resolve);
				setTick((value) => value + 1);
			}),
		[],
	);
	return { data, error, loading, reload };
}

/** 监测横向滚动条两端是否还有溢出内容，给 CSS 边缘渐变遮罩提供信号。 */
export function useHorizontalScrollAffordance<T extends HTMLElement>(
	dep?: unknown,
): React.RefObject<T | null> {
	const ref = useRef<T | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 依赖变化时重新测量横向溢出
	useEffect(() => {
		const el = ref.current;
		if (el === null) return;
		const sync = () => {
			const overflow = el.scrollWidth - el.clientWidth > 2;
			const hasStart = overflow && el.scrollLeft > 2;
			const hasEnd =
				overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
			if (hasStart) el.setAttribute("data-scroll-start", "true");
			else el.removeAttribute("data-scroll-start");
			if (hasEnd) el.setAttribute("data-scroll-end", "true");
			else el.removeAttribute("data-scroll-end");
		};
		sync();
		el.addEventListener("scroll", sync, { passive: true });
		window.addEventListener("resize", sync, { passive: true });
		const observer =
			typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
		observer?.observe(el);
		return () => {
			el.removeEventListener("scroll", sync);
			window.removeEventListener("resize", sync);
			observer?.disconnect();
		};
	}, [dep]);
	return ref;
}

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

/** 做一次写操作：失败时用提示条说明原因，成功后执行 `then`。 */
export function useAct(): (
	work: () => Promise<unknown>,
	done?: string | (() => void),
) => Promise<boolean> {
	const toast = useToast();
	return useCallback(
		async (work, done) => {
			try {
				await work();
			} catch (error) {
				toast(errorText(error));
				return false;
			}
			if (typeof done === "string") toast(done);
			else done?.();
			return true;
		},
		[toast],
	);
}

export interface SegOption<T extends string> {
	readonly v: T;
	readonly label: string;
}

export function Seg<T extends string>({
	options,
	value,
	onChange,
	label,
	small,
}: {
	readonly options: readonly SegOption<T>[];
	readonly value: T | null;
	readonly onChange: (value: T) => void;
	readonly label: string;
	readonly small?: boolean;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: 原型用 div 分组
		<div className={small ? "seg sm" : "seg"} role="group" aria-label={label}>
			{options.map((option) => (
				<button
					type="button"
					key={option.v}
					aria-pressed={option.v === value}
					onClick={() => onChange(option.v)}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

export function Sw({
	checked,
	onChange,
	label,
	disabled,
}: {
	readonly checked: boolean;
	readonly onChange: (value: boolean) => void;
	readonly label: string;
	readonly disabled?: boolean;
}) {
	return (
		<button
			type="button"
			className="sw"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			disabled={disabled}
			onClick={() => onChange(!checked)}
		/>
	);
}

export function Tog({
	pressed,
	onChange,
	children,
}: {
	readonly pressed: boolean;
	readonly onChange: (value: boolean) => void;
	readonly children: ReactNode;
}) {
	return (
		<button
			type="button"
			className="tog"
			aria-pressed={pressed}
			onClick={() => onChange(!pressed)}
		>
			{children}
		</button>
	);
}

/** 就地修改：点一下就能改，离开时内容变了才提交，Esc 撤回。 */
export function Editable({
	value,
	onCommit,
	as = "p",
	className,
	placeholder,
	ariaLabel,
	multiline,
}: {
	readonly value: string;
	readonly onCommit: (text: string) => void;
	readonly as?: "p" | "h3" | "span" | "dd" | "td";
	readonly className?: string;
	/** 空的时候显示的浅色提示；不算内容，也不会被保存。 */
	readonly placeholder?: string;
	readonly ariaLabel?: string;
	readonly multiline?: boolean;
}) {
	const Tag = as;
	const [dirty, setDirty] = useState(false);
	const [trackedValue, setTrackedValue] = useState(value);
	if (trackedValue !== value) {
		setTrackedValue(value);
		setDirty(false);
	}
	const skipCommitRef = useRef(false);
	const isMultiline = multiline ?? (as === "p" || as === "dd");
	return (
		<Tag
			className={className}
			// biome-ignore lint/a11y/useSemanticElements: contentEditable <Tag> preserves inline p/h3/dd semantics while exposing textbox role
			role="textbox"
			aria-label={ariaLabel ?? placeholder ?? "可编辑内容"}
			aria-multiline={isMultiline ? "true" : undefined}
			data-placeholder={placeholder}
			data-dirty={dirty ? "" : undefined}
			contentEditable
			suppressContentEditableWarning
			onInput={(event) => {
				const text = (event.currentTarget.textContent ?? "").trim();
				setDirty(text !== value.trim());
			}}
			onBlur={(event) => {
				if (skipCommitRef.current) {
					skipCommitRef.current = false;
					setDirty(false);
					return;
				}
				const text = (event.currentTarget.textContent ?? "").trim();
				setDirty(false);
				if (text !== value.trim()) onCommit(text);
			}}
			onKeyDown={(event) => {
				if (isImeComposing(event)) return;
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					skipCommitRef.current = true;
					event.currentTarget.textContent = value;
					setDirty(false);
					event.currentTarget.blur();
					return;
				}
				if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					event.currentTarget.blur();
				}
			}}
		>
			{value}
		</Tag>
	);
}

export function Cover({
	storyId,
	title,
	style,
}: {
	readonly storyId: string;
	readonly title: string;
	readonly style?: React.CSSProperties;
}) {
	return (
		<img
			className="cover"
			src={api.storyCoverUrl(storyId)}
			alt={`${title}的卡面图`}
			width={240}
			height={360}
			// 同一个故事的卡面图在页面之间共用一个转场名，换页时图会飞到新位置。
			style={{ viewTransitionName: coverName(storyId), ...style }}
		/>
	);
}

function coverName(storyId: string): string {
	return `cover-${storyId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

/** 带转场的站内链接：浏览器不支持时就是普通链接。 */
export function TLink({ to, onClick, ...rest }: LinkProps & { to: string }) {
	const navigate = useNavigate();
	return (
		<Link
			to={to}
			{...rest}
			onClick={(event) => {
				onClick?.(event);
				if (
					event.defaultPrevented ||
					event.button !== 0 ||
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.altKey
				) {
					return;
				}
				event.preventDefault();
				travel(to, () => navigate(to));
			}}
		/>
	);
}

/** 数字从上一个值滚到新值。 */
export function Num({ value }: { readonly value: number }) {
	const [shown, setShown] = useState(0);
	const from = useRef(0);
	useEffect(() => {
		if (reducedMotion() || from.current === value) {
			from.current = value;
			setShown(value);
			return;
		}
		const start = from.current;
		const began = performance.now();
		let frame = requestAnimationFrame(function tick(now) {
			const t = Math.min((now - began) / 900, 1);
			const eased = 1 - (1 - t) ** 4;
			setShown(Math.round(start + (value - start) * eased));
			if (t < 1) frame = requestAnimationFrame(tick);
			else from.current = value;
		});
		return () => cancelAnimationFrame(frame);
	}, [value]);
	return <>{shown}</>;
}

/** 倒计时环：`total` 段里亮 `done` 段。 */
export function Clock({
	done,
	total,
}: {
	readonly done: number;
	readonly total: number;
}) {
	const size = 46;
	const center = size / 2;
	const radius = center - 5;
	const gap = 0.2;
	const count = Math.max(1, Math.min(total, 12));
	const lit = Math.round((Math.max(0, Math.min(done, total)) / total) * count);
	const point = (angle: number) =>
		`${(center + radius * Math.cos(angle)).toFixed(2)} ${(center + radius * Math.sin(angle)).toFixed(2)}`;
	const arcs = Array.from({ length: count }, (_, index) => {
		const from = (index / count) * 2 * Math.PI - Math.PI / 2 + gap / 2;
		const to = ((index + 1) / count) * 2 * Math.PI - Math.PI / 2 - gap / 2;
		return {
			key: `arc-${index}`,
			on: index < lit,
			d: `M${point(from)} A${radius} ${radius} 0 0 1 ${point(to)}`,
		};
	});
	return (
		<svg
			className="clock"
			viewBox={`0 0 ${size} ${size}`}
			width={size}
			height={size}
			role="img"
			aria-label={`倒计时 ${done}/${total}`}
		>
			{arcs.map((arc) => (
				<path key={arc.key} className={arc.on ? "on" : "off"} d={arc.d} />
			))}
			<text x={center} y={center + 3.5} textAnchor="middle">
				{done}/{total}
			</text>
		</svg>
	);
}

export function formatTokens(value: number | null | undefined): string {
	if (value === null || value === undefined) return "—";
	return value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
}

export function showValue(value: unknown): string {
	if (typeof value === "string") return value;
	return JSON.stringify(value) ?? "";
}

/** 逗号/顿号分隔的列表输入：保留输入过程中的分隔符，失焦或按回车时规范化提交。 */
export function TagListInput({
	value,
	onCommit,
	separator = ", ",
	placeholder,
	ariaLabel,
	disabled,
	className,
}: {
	readonly value: readonly string[];
	readonly onCommit: (items: string[]) => void;
	readonly separator?: string;
	readonly placeholder?: string;
	readonly ariaLabel?: string;
	readonly disabled?: boolean;
	readonly className?: string;
}) {
	const serialized = value.join(separator);
	const [draft, setDraft] = useState(serialized);
	const [tracked, setTracked] = useState(serialized);
	if (tracked !== serialized) {
		setTracked(serialized);
		setDraft(serialized);
	}
	const commit = (raw: string) => {
		if (raw === tracked) return;
		const next = raw
			.split(/[\n,，、]+/)
			.map((item) => item.trim())
			.filter((item) => item.length > 0);
		const joined = next.join(separator);
		setDraft(joined);
		setTracked(joined);
		onCommit(next);
	};
	return (
		<input
			type="text"
			className={className}
			aria-label={ariaLabel}
			placeholder={placeholder}
			disabled={disabled}
			value={draft}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={(event) => commit(event.currentTarget.value)}
			onKeyDown={(event) => {
				if (isImeComposing(event)) return;
				if (event.key === "Enter") {
					event.preventDefault();
					commit(event.currentTarget.value);
				}
			}}
		/>
	);
}

/** 故事级刷新信号：供助手抽屉批准改写/台账变更后通知当前页面即时重读。 */
export const STORY_MUTATED_EVENT = "dramaticer:story-mutated";

export function emitStoryMutated(storyId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent(STORY_MUTATED_EVENT, { detail: { storyId } }),
	);
}

export function onStoryMutated(
	storyId: string,
	listener: () => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event) => {
		const detail = (event as CustomEvent<{ storyId?: string }>).detail;
		if (detail?.storyId === undefined || detail.storyId === storyId) {
			listener();
		}
	};
	window.addEventListener(STORY_MUTATED_EVENT, handler);
	return () => window.removeEventListener(STORY_MUTATED_EVENT, handler);
}

/** 就地修改的文本转回状态值：能当 JSON 读就按 JSON，否则是字符串。 */
export function parseValue(text: string, previous: unknown): unknown {
	if (typeof previous === "string") return text;
	if (typeof previous === "boolean") {
		const trimmed = text.trim();
		if (trimmed === "是" || trimmed === "true") return true;
		if (trimmed === "否" || trimmed === "false") return false;
	}
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}
