import type { StoryOpeningsView, StoryPath } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import { NEXT_TESTIDS } from "./testids";

const POLL_MS = 1_000;

export function NextOpeningCandidates({
	storyId,
	active = true,
	onPicked,
}: {
	readonly storyId: string;
	readonly active?: boolean;
	readonly onPicked: (path: StoryPath) => void;
}) {
	const [view, setView] = useState<StoryOpeningsView | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!active || storyId.length === 0) return;
		let cancelled = false;
		const load = () => {
			void api
				.getOpenings(storyId, "pending")
				.then((value) => {
					if (!cancelled) {
						setView(value);
						setError(null);
					}
				})
				.catch((cause) => {
					if (!cancelled) {
						setError(cause instanceof Error ? cause.message : String(cause));
					}
				});
		};
		load();
		const timer = window.setInterval(load, POLL_MS);
		return () => {
			cancelled = true;
			window.clearInterval(timer);
		};
	}, [active, storyId]);

	const candidates = view?.candidates ?? [];
	const generating = view?.generating === true;

	const regenerate = async () => {
		if (busy || generating) return;
		setBusy(true);
		setError(null);
		try {
			await api.generateOpenings(storyId);
			setView((prev) => (prev === null ? prev : { ...prev, generating: true }));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	const pick = async (candidate: StoryOpeningsView["candidates"][number]) => {
		if (busy || generating) return;
		setBusy(true);
		setError(null);
		try {
			const result = await api.pickOpening(storyId, candidate.id);
			onPicked(result.path);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section
			className="next-opening"
			aria-label="开场"
			data-testid={NEXT_TESTIDS.openingSection}
		>
			{error === null ? null : <p role="alert">{error}</p>}
			{candidates.length > 0 ? (
				<div className="next-opening-cards">
					{candidates.map((candidate) => (
						<button
							key={candidate.id}
							type="button"
							className="next-opening-card"
							disabled={busy || generating}
							data-testid={`${NEXT_TESTIDS.openingCandidatePrefix}${candidate.id}`}
							onClick={() => void pick(candidate)}
						>
							{candidate.raw}
						</button>
					))}
				</div>
			) : null}
			<button
				type="button"
				className="next-btn"
				disabled={busy || generating}
				data-testid={NEXT_TESTIDS.openingRegenerateBtn}
				onClick={() => void regenerate()}
			>
				{generating || busy
					? "生成中…"
					: candidates.length > 0
						? "换一批开局"
						: "生成开局候选"}
			</button>
		</section>
	);
}
