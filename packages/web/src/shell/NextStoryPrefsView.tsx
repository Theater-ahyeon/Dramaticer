import type { StorySettings } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { NEXT_TESTIDS } from "./testids";

/** 深度工具调用上限的合法区间，与服务端 `assertDeepMaxToolCalls` 一致。 */
const DEEP_MAX_TOOL_CALLS_MIN = 1;
const DEEP_MAX_TOOL_CALLS_MAX = 200;

interface PrefsDraft {
	readonly budgetTokens: string;
	readonly deepMaxToolCalls: string;
}

function draftOf(settings: StorySettings): PrefsDraft {
	return {
		budgetTokens: String(settings.budgetTokens),
		deepMaxToolCalls: String(settings.deepMaxToolCalls),
	};
}

function parseIntegerField(
	text: string,
	label: string,
	minimum: number,
	maximum: number | null,
): { readonly value: number | null; readonly message: string | null } {
	const trimmed = text.trim();
	if (!/^\d+$/.test(trimmed)) {
		return {
			value: null,
			message:
				maximum === null
					? `${label}必须是不小于 ${minimum} 的整数`
					: `${label}必须是 ${minimum} 到 ${maximum} 之间的整数`,
		};
	}
	const value = Number(trimmed);
	if (!Number.isSafeInteger(value) || value < minimum) {
		return {
			value: null,
			message:
				maximum === null
					? `${label}必须是不小于 ${minimum} 的整数`
					: `${label}必须是 ${minimum} 到 ${maximum} 之间的整数`,
		};
	}
	if (maximum !== null && value > maximum) {
		return {
			value: null,
			message: `${label}必须是 ${minimum} 到 ${maximum} 之间的整数`,
		};
	}
	return { value, message: null };
}

/** 单故事的高级设置：上下文预算与深度工具调用上限，保存后写回服务端。 */
export function NextStoryPrefsView() {
	const params = useParams();
	const storyId = params.storyId ?? "";
	const [settings, setSettings] = useState<StorySettings | null>(null);
	const [draft, setDraft] = useState<PrefsDraft | null>(null);
	const [errors, setErrors] = useState<readonly string[]>([]);
	const [saved, setSaved] = useState(false);
	const [busy, setBusy] = useState(false);
	const [loadError, setLoadError] = useState<unknown>(null);
	const requestRef = useRef(0);

	useEffect(() => {
		requestRef.current += 1;
		const request = requestRef.current;
		setSettings(null);
		setDraft(null);
		setErrors([]);
		setSaved(false);
		setLoadError(null);
		if (storyId.length === 0) return;
		api
			.getSettings(storyId)
			.then((loaded) => {
				if (requestRef.current !== request) return;
				setSettings(loaded);
				setDraft(draftOf(loaded));
			})
			.catch((error: unknown) => {
				if (requestRef.current !== request) return;
				setLoadError(error);
			});
	}, [storyId]);

	const update = (patch: Partial<PrefsDraft>): void => {
		setDraft((previous) =>
			previous === null ? previous : { ...previous, ...patch },
		);
		setSaved(false);
	};

	const save = async (): Promise<void> => {
		if (busy || draft === null || settings === null) return;
		const budget = parseIntegerField(
			draft.budgetTokens,
			"上下文预算（字量）",
			0,
			null,
		);
		const deepCalls = parseIntegerField(
			draft.deepMaxToolCalls,
			"深度工具调用上限",
			DEEP_MAX_TOOL_CALLS_MIN,
			DEEP_MAX_TOOL_CALLS_MAX,
		);
		const nextErrors = [budget.message, deepCalls.message].filter(
			(message): message is string => message !== null,
		);
		setErrors(nextErrors);
		setSaved(false);
		if (
			nextErrors.length > 0 ||
			budget.value === null ||
			deepCalls.value === null
		)
			return;
		setBusy(true);
		setLoadError(null);
		try {
			const updated = await api.updateSettings(storyId, {
				budgetTokens: budget.value,
				deepMaxToolCalls: deepCalls.value,
			});
			setSettings(updated);
			setDraft(draftOf(updated));
			setSaved(true);
		} catch (error) {
			setLoadError(error);
		} finally {
			setBusy(false);
		}
	};

	return (
		<main
			className="next-page"
			data-testid={NEXT_TESTIDS.storyPrefsView}
			data-view="prefs"
		>
			<header className="next-page-head">
				<div>
					<h1 className="next-page-title">设置</h1>
					<p className="next-muted">这个故事的上下文预算与深度回合上限</p>
				</div>
				<Link
					className="next-btn"
					to={`/stories/${encodeURIComponent(storyId)}/play`}
				>
					返回故事
				</Link>
			</header>

			<ErrorNotice error={loadError} />

			{settings === null || draft === null ? (
				<p className="next-muted">正在读取故事设置…</p>
			) : (
				<section className="next-card next-stack">
					<h2>故事设置</h2>
					<label className="next-stack">
						<span className="next-muted">上下文预算（字量）</span>
						<input
							className="next-input"
							inputMode="numeric"
							value={draft.budgetTokens}
							disabled={busy}
							data-testid={NEXT_TESTIDS.storyPrefsBudgetInput}
							onChange={(event) => update({ budgetTokens: event.target.value })}
						/>
					</label>

					<details
						className="advanced-more"
						data-testid={NEXT_TESTIDS.storyPrefsAdvanced}
					>
						<summary>更多参数（深度上限）</summary>
						<div className="next-stack">
							<label className="next-stack">
								<span className="next-muted">
									深度工具调用上限（{DEEP_MAX_TOOL_CALLS_MIN} 到{" "}
									{DEEP_MAX_TOOL_CALLS_MAX}）
								</span>
								<input
									className="next-input"
									inputMode="numeric"
									aria-label="深度工具调用上限"
									value={draft.deepMaxToolCalls}
									disabled={busy}
									data-testid={NEXT_TESTIDS.storyPrefsDeepCallsInput}
									onChange={(event) =>
										update({ deepMaxToolCalls: event.target.value })
									}
								/>
							</label>
						</div>
					</details>

					{errors.length > 0 ? (
						<ul
							className="settings-errors next-health-alert"
							data-testid={NEXT_TESTIDS.storyPrefsErrors}
						>
							{errors.map((message) => (
								<li key={message}>{message}</li>
							))}
						</ul>
					) : null}

					<div className="next-row">
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busy}
							data-testid={NEXT_TESTIDS.storyPrefsSaveBtn}
							onClick={() => void save()}
						>
							{busy ? "保存中…" : "保存故事设置"}
						</button>
						{saved ? (
							<output data-testid={NEXT_TESTIDS.storyPrefsSaved}>已保存</output>
						) : null}
					</div>
				</section>
			)}
		</main>
	);
}
