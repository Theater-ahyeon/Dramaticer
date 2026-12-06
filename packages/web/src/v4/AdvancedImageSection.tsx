import type { ImageWorkflowView, NodeImage } from "@dramaticer/protocol";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { IMAGE_TRIGGER_CHOICES, type ImageSettingsDraft } from "./image-form";

const NODE_IMAGE_STATUS_LABELS: Readonly<Record<string, string>> = {
	pending: "排队中",
	running: "绘制中",
	done: "已完成",
	failed: "失败",
};

function Field({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: label 直接包住调用方传入的输入控件
		<label className="plan-field">
			<span>{label}</span>
			{children}
		</label>
	);
}

export function AdvancedImageSection({
	storyId,
	image,
	imageWorkflows,
	settingsBusy,
	onUpdateImage,
	onError,
}: {
	readonly storyId: string;
	readonly image: ImageSettingsDraft;
	readonly imageWorkflows: readonly ImageWorkflowView[];
	readonly settingsBusy: boolean;
	readonly onUpdateImage: (patch: Partial<ImageSettingsDraft>) => void;
	readonly onError: (error: unknown) => void;
}) {
	const [organizerBusy, setOrganizerBusy] = useState(false);
	const [organizerNotice, setOrganizerNotice] = useState<string | null>(null);
	const [organizerHead, setOrganizerHead] = useState<string | null>(null);
	const [organizerImages, setOrganizerImages] = useState<readonly NodeImage[]>(
		[],
	);

	const refreshOrganizer = useCallback((): void => {
		void api
			.getPath(storyId)
			.then((path) => {
				const node = [...path.nodes]
					.reverse()
					.find((item) => item.role === "assistant");
				setOrganizerHead(node?.id ?? null);
				setOrganizerImages(node?.images ?? []);
			})
			.catch(() => {
				setOrganizerHead(null);
				setOrganizerImages([]);
			});
	}, [storyId]);

	useEffect(() => {
		refreshOrganizer();
	}, [refreshOrganizer]);

	const updateReplacementRules = (
		rules: ImageSettingsDraft["replacementRules"],
	): void => {
		onUpdateImage({ replacementRules: rules });
	};

	const organizeCurrentFloor = (): void => {
		if (organizerBusy) return;
		if (organizerHead === null) {
			setOrganizerNotice("当前路径上还没有助手楼层");
			return;
		}
		setOrganizerBusy(true);
		setOrganizerNotice(null);
		void api
			.organizeNodeImages(storyId, organizerHead)
			.then((result) => {
				setOrganizerNotice(
					`已排入后台整理（任务 ${result.jobId}）；稍后刷新结果`,
				);
			})
			.catch((error: unknown) => {
				onError(error);
			})
			.finally(() => {
				setOrganizerBusy(false);
			});
	};

	const imageWorkflowOptions = [
		{ value: "", label: "未选择" },
		...imageWorkflows.map((record) => ({
			value: record.id,
			label: record.name,
		})),
		...(image.workflowId.length > 0 &&
		!imageWorkflows.some((record) => record.id === image.workflowId)
			? [
					{
						value: image.workflowId,
						label: `已删除的生图模板（${image.workflowId}）`,
					},
				]
			: []),
	];

	return (
		<section className="director-section" aria-label="生图">
			<header className="director-section-head">
				<h2>生图</h2>
				<span className="ledger-tag">
					{image.mode === "off"
						? "已关闭"
						: image.trigger === "floor"
							? "每楼整理一张"
							: image.trigger === "manual"
								? "只手动整理"
								: "每场末整理一张"}
				</span>
			</header>
			<div className="settings-grid">
				<Field label="触发频率">
					<select
						value={image.mode === "off" ? "off" : image.trigger}
						onChange={(event) => {
							const value = event.target.value as
								| ImageSettingsDraft["trigger"]
								| "off";
							if (value === "off") {
								onUpdateImage({ mode: "off" });
								return;
							}
							onUpdateImage({
								trigger: value,
								mode: value === "manual" ? "manual" : "auto",
							});
						}}
						disabled={settingsBusy}
					>
						{IMAGE_TRIGGER_CHOICES.map((choice) => (
							<option key={choice.value} value={choice.value}>
								{choice.label}
							</option>
						))}
					</select>
				</Field>
				<Field label="生图模板">
					<select
						value={image.workflowId}
						onChange={(event) =>
							onUpdateImage({ workflowId: event.target.value })
						}
						disabled={settingsBusy}
					>
						{imageWorkflowOptions.map((choice) => (
							<option key={choice.value} value={choice.value}>
								{choice.label}
							</option>
						))}
					</select>
				</Field>
				<Field label="每楼最多插图（1 到 4）">
					<input
						type="text"
						inputMode="numeric"
						value={image.maxPerFloor}
						onChange={(event) =>
							onUpdateImage({ maxPerFloor: event.target.value })
						}
						disabled={settingsBusy}
					/>
				</Field>
				<Field label="两次插图的最小楼层间隔（0 到 100）">
					<input
						type="text"
						inputMode="numeric"
						value={image.minFloorsBetween}
						onChange={(event) =>
							onUpdateImage({ minFloorsBetween: event.target.value })
						}
						disabled={settingsBusy}
					/>
				</Field>
				<Field label="参考最近提示词条数（0 到 10）">
					<input
						type="text"
						inputMode="numeric"
						value={image.recentPromptHistory}
						onChange={(event) =>
							onUpdateImage({
								recentPromptHistory: event.target.value,
							})
						}
						disabled={settingsBusy}
					/>
				</Field>
			</div>
			<div className="settings-override" aria-label="提示词替换规则">
				<p className="ledger-meta">替换规则</p>
				{image.replacementRules.map((rule, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: 规则按位置编辑，查找内容可能还没填
					<div className="plan-field-row" key={index}>
						<Field label={`规则 ${index + 1} 查找`}>
							<input
								type="text"
								value={rule.pattern}
								onChange={(event) =>
									updateReplacementRules(
										image.replacementRules.map((item, position) =>
											position === index
												? { ...item, pattern: event.target.value }
												: item,
										),
									)
								}
								disabled={settingsBusy}
							/>
						</Field>
						<Field label={`规则 ${index + 1} 替换为`}>
							<input
								type="text"
								value={rule.replacement}
								onChange={(event) =>
									updateReplacementRules(
										image.replacementRules.map((item, position) =>
											position === index
												? { ...item, replacement: event.target.value }
												: item,
										),
									)
								}
								disabled={settingsBusy}
							/>
						</Field>
						<label className="plan-check">
							<input
								type="checkbox"
								checked={rule.isRegex}
								onChange={(event) =>
									updateReplacementRules(
										image.replacementRules.map((item, position) =>
											position === index
												? { ...item, isRegex: event.target.checked }
												: item,
										),
									)
								}
								disabled={settingsBusy}
							/>
							<span>正则</span>
						</label>
						<label className="plan-check">
							<input
								type="checkbox"
								checked={rule.enabled}
								onChange={(event) =>
									updateReplacementRules(
										image.replacementRules.map((item, position) =>
											position === index
												? { ...item, enabled: event.target.checked }
												: item,
										),
									)
								}
								disabled={settingsBusy}
							/>
							<span>启用</span>
						</label>
						<button
							type="button"
							className="plan-remove"
							onClick={() =>
								updateReplacementRules(
									image.replacementRules.filter(
										(_item, position) => position !== index,
									),
								)
							}
							disabled={settingsBusy}
						>
							删除
						</button>
					</div>
				))}
				<button
					type="button"
					onClick={() =>
						updateReplacementRules([
							...image.replacementRules,
							{
								pattern: "",
								replacement: "",
								isRegex: false,
								enabled: true,
							},
						])
					}
					disabled={settingsBusy}
				>
					新增替换规则
				</button>
			</div>
			<div className="plan-toolbar" aria-label="画面整理">
				<button
					type="button"
					onClick={organizeCurrentFloor}
					disabled={organizerBusy}
				>
					{organizerBusy ? "正在整理…" : "整理当前楼层画面"}
				</button>
				<button type="button" onClick={refreshOrganizer}>
					刷新结果
				</button>
				{organizerNotice === null ? null : (
					<span className="ledger-tag">{organizerNotice}</span>
				)}
			</div>
			{organizerImages.length === 0 ? (
				<p className="muted">当前楼层还没有画面整理结果。</p>
			) : (
				<ul className="image-workflow-list" aria-label="最近的画面整理">
					{organizerImages.map((item) => (
						<li className="image-workflow-card" key={item.id}>
							<div className="image-workflow-head">
								<strong>{item.title ?? "未命名插图"}</strong>
								<span className="ledger-tag">
									{NODE_IMAGE_STATUS_LABELS[item.status] ?? item.status}
								</span>
							</div>
							<p className="ledger-meta">
								{item.insertAfterParagraph === null
									? "插入位置未记录"
									: `插在第 ${item.insertAfterParagraph} 段之后`}
							</p>
							<p className="muted">{item.prompt ?? "还没有提示词"}</p>
						</li>
					))}
				</ul>
			)}
			<p className="muted">
				生图模板在<Link to="/settings">设置</Link>里导入；视觉档案在本页下方。
			</p>
		</section>
	);
}
