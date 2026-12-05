import type { CharacterOutfit } from "@dramaticer/protocol";
import { useState } from "react";
import { api } from "../api";
import { Sw } from "./ui";
import {
	VisualField,
	type VisualRunFn,
	nowText,
	tagsToText,
	textToTags,
} from "./visual-profile-helpers";

export function VisualOutfitList({
	storyId,
	defaultCharacter,
	hasProfiles,
	outfits,
	busy,
	run,
}: {
	readonly storyId: string;
	readonly defaultCharacter: string;
	readonly hasProfiles: boolean;
	readonly outfits: readonly CharacterOutfit[];
	readonly busy: boolean;
	readonly run: VisualRunFn;
}) {
	const [outfitDraft, setOutfitDraft] = useState<CharacterOutfit | null>(null);

	const newOutfit = (): void => {
		const now = nowText();
		setOutfitDraft({
			id: `outfit-${Date.now().toString(36)}`,
			storyId,
			character: defaultCharacter,
			name: "新服装",
			upperVisible: [],
			upperHidden: [],
			fullVisible: [],
			fullHidden: [],
			isDefault: outfits.every(
				(outfit) => outfit.character !== defaultCharacter,
			),
			locked: false,
			createdAt: now,
			updatedAt: now,
		});
	};

	const saveOutfit = (): void => {
		if (outfitDraft === null) return;
		const updated = {
			...outfitDraft,
			updatedAt: nowText(),
		};
		const next = outfits.some((outfit) => outfit.id === updated.id)
			? outfits.map((outfit) => (outfit.id === updated.id ? updated : outfit))
			: [...outfits, updated];
		const normalized = updated.isDefault
			? next.map((outfit) =>
					outfit.character === updated.character && outfit.id !== updated.id
						? { ...outfit, isDefault: false }
						: outfit,
				)
			: next;
		void run(
			() => api.saveCharacterOutfits(storyId, normalized),
			`已保存服装：${updated.name}`,
		).then((ok) => {
			if (ok) setOutfitDraft(null);
		});
	};

	const deleteOutfit = (outfit: CharacterOutfit): void => {
		void run(
			() =>
				api.saveCharacterOutfits(
					storyId,
					outfits.filter((item) => item.id !== outfit.id),
				),
			`已删除服装：${outfit.name}`,
		).then((ok) => {
			if (ok) setOutfitDraft(null);
		});
	};

	return (
		<section className="director-section" aria-label="独立服装">
			<header className="director-section-head">
				<h2>独立服装</h2>
				<span className="ledger-tag">{outfits.length} 套</span>
			</header>
			<div className="plan-toolbar">
				<button
					type="button"
					disabled={busy || !hasProfiles}
					onClick={newOutfit}
				>
					新增服装
				</button>
			</div>
			{outfits.length === 0 ? (
				<p className="muted">还没有独立服装；可以新增，或从角色库导入。</p>
			) : (
				<ul className="image-workflow-list">
					{outfits.map((outfit) => (
						<li
							className="image-workflow-card"
							key={outfit.id}
							data-outfit={outfit.name}
						>
							<div className="image-workflow-head">
								<strong>{outfit.character}</strong>
								<span className="ledger-tag">{outfit.name}</span>
								{outfit.isDefault ? (
									<span className="ledger-tag">默认</span>
								) : null}
								{outfit.locked ? (
									<span className="ledger-tag">锁定</span>
								) : null}
							</div>
							<p className="ledger-meta">
								上身可见：{outfit.upperVisible.join("、") || "无"} · 上身隐藏：
								{outfit.upperHidden.join("、") || "无"}
							</p>
							<p className="ledger-meta">
								全身可见：{outfit.fullVisible.join("、") || "无"} · 全身隐藏：
								{outfit.fullHidden.join("、") || "无"}
							</p>
							<button
								type="button"
								className="btn sm"
								onClick={() => setOutfitDraft(outfit)}
							>
								编辑服装
							</button>
							{outfitDraft?.id === outfit.id ? (
								<div className="image-profile-editor">
									<div className="settings-grid">
										<VisualField label="人物">
											<input
												aria-label="服装人物"
												value={outfitDraft.character}
												onChange={(event) =>
													setOutfitDraft({
														...outfitDraft,
														character: event.target.value.trim(),
													})
												}
											/>
										</VisualField>
										<VisualField label="服装名称">
											<input
												aria-label="服装名称"
												value={outfitDraft.name}
												onChange={(event) =>
													setOutfitDraft({
														...outfitDraft,
														name: event.target.value,
													})
												}
											/>
										</VisualField>
										<VisualField label="上身·可见">
											<input
												aria-label="上身可见"
												value={tagsToText(outfitDraft.upperVisible)}
												onChange={(event) =>
													setOutfitDraft({
														...outfitDraft,
														upperVisible: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
										<VisualField label="上身·隐藏">
											<input
												aria-label="上身隐藏"
												value={tagsToText(outfitDraft.upperHidden)}
												onChange={(event) =>
													setOutfitDraft({
														...outfitDraft,
														upperHidden: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
										<VisualField label="全身·可见">
											<input
												aria-label="全身可见"
												value={tagsToText(outfitDraft.fullVisible)}
												onChange={(event) =>
													setOutfitDraft({
														...outfitDraft,
														fullVisible: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
										<VisualField label="全身·隐藏">
											<input
												aria-label="全身隐藏"
												value={tagsToText(outfitDraft.fullHidden)}
												onChange={(event) =>
													setOutfitDraft({
														...outfitDraft,
														fullHidden: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
									</div>
									<div className="plan-toolbar">
										<span className="inline">
											<Sw
												checked={outfitDraft.isDefault}
												label="默认服装"
												onChange={(isDefault) =>
													setOutfitDraft({ ...outfitDraft, isDefault })
												}
											/>
											默认服装
										</span>
										<span className="inline">
											<Sw
												checked={outfitDraft.locked}
												label="锁定服装"
												onChange={(locked) =>
													setOutfitDraft({ ...outfitDraft, locked })
												}
											/>
											锁定服装
										</span>
										<button type="button" disabled={busy} onClick={saveOutfit}>
											保存服装
										</button>
										<button
											type="button"
											disabled={busy}
											onClick={() => deleteOutfit(outfit)}
										>
											删除服装
										</button>
										<button type="button" onClick={() => setOutfitDraft(null)}>
											取消
										</button>
									</div>
								</div>
							) : null}
						</li>
					))}
				</ul>
			)}
			{outfitDraft !== null &&
			!outfits.some((outfit) => outfit.id === outfitDraft.id) ? (
				<div className="image-profile-editor">
					<div className="settings-grid">
						<VisualField label="人物">
							<input
								aria-label="新服装人物"
								value={outfitDraft.character}
								onChange={(event) =>
									setOutfitDraft({
										...outfitDraft,
										character: event.target.value.trim(),
									})
								}
							/>
						</VisualField>
						<VisualField label="服装名称">
							<input
								aria-label="新服装名称"
								value={outfitDraft.name}
								onChange={(event) =>
									setOutfitDraft({
										...outfitDraft,
										name: event.target.value,
									})
								}
							/>
						</VisualField>
						<VisualField label="上身·可见">
							<input
								aria-label="新服装上身可见"
								value={tagsToText(outfitDraft.upperVisible)}
								onChange={(event) =>
									setOutfitDraft({
										...outfitDraft,
										upperVisible: textToTags(event.target.value),
									})
								}
							/>
						</VisualField>
						<VisualField label="上身·隐藏">
							<input
								aria-label="新服装上身隐藏"
								value={tagsToText(outfitDraft.upperHidden)}
								onChange={(event) =>
									setOutfitDraft({
										...outfitDraft,
										upperHidden: textToTags(event.target.value),
									})
								}
							/>
						</VisualField>
						<VisualField label="全身·可见">
							<input
								aria-label="新服装全身可见"
								value={tagsToText(outfitDraft.fullVisible)}
								onChange={(event) =>
									setOutfitDraft({
										...outfitDraft,
										fullVisible: textToTags(event.target.value),
									})
								}
							/>
						</VisualField>
						<VisualField label="全身·隐藏">
							<input
								aria-label="新服装全身隐藏"
								value={tagsToText(outfitDraft.fullHidden)}
								onChange={(event) =>
									setOutfitDraft({
										...outfitDraft,
										fullHidden: textToTags(event.target.value),
									})
								}
							/>
						</VisualField>
					</div>
					<div className="plan-toolbar">
						<button type="button" disabled={busy} onClick={saveOutfit}>
							保存服装
						</button>
						<button type="button" onClick={() => setOutfitDraft(null)}>
							取消
						</button>
					</div>
				</div>
			) : null}
		</section>
	);
}
