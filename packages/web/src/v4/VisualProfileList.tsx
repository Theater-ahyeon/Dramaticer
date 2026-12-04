import type {
	CharacterVisualProfile,
	VisualDressState,
	VisualSlotPart,
	VisualSlotView,
} from "@dramaticer/core";
import {
	VISUAL_DRESS_STATES,
	VISUAL_SLOT_PARTS,
	VISUAL_SLOT_VIEWS,
} from "@dramaticer/core/image-vocabulary";
import type { StoryVisualProfilesView } from "@dramaticer/protocol";
import { useState } from "react";
import { api } from "../api";
import { Sw } from "./ui";
import {
	VisualField,
	type VisualRunFn,
	tagsToText,
	textToTags,
} from "./visual-profile-helpers";

const PART_LABELS: Readonly<Record<VisualSlotPart, string>> = {
	face: "脸",
	upper: "上身",
	full: "全身",
};

const VIEW_LABELS: Readonly<Record<VisualSlotView, string>> = {
	front: "正面",
	back: "背面",
};

const STATE_LABELS: Readonly<Record<VisualDressState, string>> = {
	clothed: "着装",
	bare: "裸露",
};

export function VisualProfileList({
	storyId,
	profiles,
	busy,
	run,
	onReload,
	onClearFeedback,
}: {
	readonly storyId: string;
	readonly profiles: StoryVisualProfilesView["profiles"];
	readonly busy: boolean;
	readonly run: VisualRunFn;
	readonly onReload: () => void;
	readonly onClearFeedback: () => void;
}) {
	const [profileDraft, setProfileDraft] =
		useState<CharacterVisualProfile | null>(null);

	const startProfile = (profile: CharacterVisualProfile): void => {
		setProfileDraft(profile);
		onClearFeedback();
	};

	const updateSlot = (
		part: VisualSlotPart,
		view: VisualSlotView,
		state: VisualDressState,
		text: string,
	): void => {
		if (profileDraft === null) return;
		setProfileDraft({
			...profileDraft,
			slots: {
				...profileDraft.slots,
				[part]: {
					...profileDraft.slots[part],
					[view]: {
						...profileDraft.slots[part][view],
						[state]: textToTags(text),
					},
				},
			},
		});
	};

	const saveProfile = (): void => {
		if (profileDraft === null) return;
		const next = profiles.map((record) =>
			record.character === profileDraft.character
				? profileDraft
				: record.profile,
		);
		void run(
			() => api.saveVisualProfiles(storyId, next),
			`已保存 ${profileDraft.character} 的视觉档案`,
		).then((ok) => {
			if (ok) setProfileDraft(null);
		});
	};

	return (
		<section className="director-section" aria-label="分格视觉档案">
			<header className="director-section-head">
				<h2>分格视觉档案</h2>
				<span className="ledger-tag">{profiles.length} 人</span>
			</header>
			<div className="plan-toolbar">
				<button
					type="button"
					disabled={busy}
					onClick={() => {
						void run(
							() => api.generateVisualProfiles(storyId),
							"视觉档案已加入后台队列",
						);
					}}
				>
					重新生成视觉档案
				</button>
				<button type="button" disabled={busy} onClick={onReload}>
					刷新
				</button>
			</div>
			{profiles.length === 0 ? (
				<p className="muted">还没有视觉档案；可以生成或导入。</p>
			) : (
				<ul className="image-profile-list">
					{profiles.map((record) => (
						<li
							className="image-profile-card"
							key={record.character}
							data-character={record.character}
						>
							<div className="image-workflow-head">
								<strong>{record.character}</strong>
								<span className="ledger-tag">{record.source}</span>
								<Sw
									checked={record.profile.locked}
									label={`锁定 ${record.character}`}
									onChange={(locked) => {
										void run(
											() =>
												api.saveVisualProfiles(
													storyId,
													profiles.map((item) =>
														item.character === record.character
															? { ...item.profile, locked }
															: item.profile,
													),
												),
											locked
												? `已锁定 ${record.character}`
												: `已解锁 ${record.character}`,
										);
									}}
								/>
							</div>
							<p className="ledger-meta">
								基础：{record.profile.base.join("、")} · 默认服装：
								{record.profile.defaultOutfit}
							</p>
							<button
								type="button"
								className="btn sm"
								onClick={() => startProfile(record.profile)}
							>
								编辑分格
							</button>
							{profileDraft !== null &&
							profileDraft.character === record.character ? (
								<div className="image-profile-editor">
									<div className="settings-grid">
										<VisualField label="基础外貌">
											<input
												aria-label={`${record.character} 基础外貌`}
												value={tagsToText(profileDraft.base)}
												onChange={(event) =>
													setProfileDraft({
														...profileDraft,
														base: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
										<VisualField label="默认服装">
											<input
												aria-label={`${record.character} 默认服装`}
												value={profileDraft.defaultOutfit}
												onChange={(event) =>
													setProfileDraft({
														...profileDraft,
														defaultOutfit: event.target.value,
													})
												}
											/>
										</VisualField>
										<VisualField label="负向标签">
											<input
												aria-label={`${record.character} 负向标签`}
												value={tagsToText(profileDraft.negative)}
												onChange={(event) =>
													setProfileDraft({
														...profileDraft,
														negative: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
										<VisualField label="固定 seed">
											<input
												aria-label={`${record.character} seed`}
												type="number"
												min={0}
												value={profileDraft.seed ?? ""}
												onChange={(event) => {
													const value = event.target.value.trim();
													setProfileDraft({
														...profileDraft,
														seed:
															value.length === 0
																? null
																: Math.max(0, Math.trunc(Number(value) || 0)),
													});
												}}
											/>
										</VisualField>
									</div>
									<div className="visual-slot-grid">
										{VISUAL_SLOT_PARTS.map((part) => (
											<fieldset key={part} className="visual-slot-part">
												<legend>{PART_LABELS[part]}</legend>
												{VISUAL_SLOT_VIEWS.map((view) => (
													<div key={view} className="visual-slot-row">
														<span className="label">{VIEW_LABELS[view]}</span>
														{VISUAL_DRESS_STATES.map((state) => (
															<label key={state} className="plan-field">
																<span>{STATE_LABELS[state]}</span>
																<input
																	aria-label={`${record.character} ${PART_LABELS[part]}·${VIEW_LABELS[view]}·${STATE_LABELS[state]}`}
																	value={tagsToText(
																		profileDraft.slots[part][view][state],
																	)}
																	placeholder="标签用顿号隔开"
																	onChange={(event) =>
																		updateSlot(
																			part,
																			view,
																			state,
																			event.target.value,
																		)
																	}
																/>
															</label>
														))}
													</div>
												))}
											</fieldset>
										))}
									</div>
									<div className="plan-toolbar">
										<button type="button" disabled={busy} onClick={saveProfile}>
											保存视觉档案
										</button>
										<button type="button" onClick={() => setProfileDraft(null)}>
											取消
										</button>
									</div>
								</div>
							) : null}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
