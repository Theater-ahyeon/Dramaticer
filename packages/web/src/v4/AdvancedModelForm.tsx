import type { ReactNode } from "react";
import {
	DIRECTOR_INTENSITY_CHOICES,
	DIRECTOR_MODE_CHOICES,
} from "./director-view";
import {
	DEEP_NUMBER_FIELDS,
	DIRECTOR_NUMBER_FIELDS,
	type DeepNumberKey,
	type DirectorFormDraft,
	type DirectorNumberKey,
	HISTORY_MODE_CHOICES,
	HISTORY_STRATEGY_CHOICES,
	type HistoryOverrideFormDraft,
	REASONING_CHOICES,
	STRUCTURED_OUTPUT_CHOICES,
	type SettingsFormDraft,
	describeHistoryPolicy,
} from "./settings-form";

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

export function AdvancedModelForm({
	draft,
	settingsBusy,
	onUpdateDraft,
	onUpdateDirector,
	onSetDeepNumber,
	onSetDirectorNumber,
	imageSection,
}: {
	readonly draft: SettingsFormDraft;
	readonly settingsBusy: boolean;
	readonly onUpdateDraft: (patch: Partial<SettingsFormDraft>) => void;
	readonly onUpdateDirector: (patch: Partial<DirectorFormDraft>) => void;
	readonly onSetDeepNumber: (key: DeepNumberKey, value: string) => void;
	readonly onSetDirectorNumber: (key: DirectorNumberKey, value: string) => void;
	readonly imageSection: ReactNode;
}) {
	return (
		<>
			<section className="director-section" aria-label="模型与生成">
				<header className="director-section-head">
					<h2>模型与生成</h2>
				</header>
				<div className="settings-grid">
					<Field label="故事模型（留空使用渠道默认）">
						<input
							type="text"
							value={draft.model}
							onChange={(event) => onUpdateDraft({ model: event.target.value })}
							disabled={settingsBusy}
							placeholder="main"
						/>
					</Field>
					<Field label="上下文预算 token">
						<input
							type="text"
							inputMode="numeric"
							value={draft.budgetTokens}
							onChange={(event) =>
								onUpdateDraft({ budgetTokens: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
					<Field label="输出上限 token">
						<input
							type="text"
							inputMode="numeric"
							value={draft.maxTokens}
							onChange={(event) =>
								onUpdateDraft({ maxTokens: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
					<Field label="温度（0 到 2）">
						<input
							type="text"
							inputMode="decimal"
							value={draft.temperature}
							onChange={(event) =>
								onUpdateDraft({ temperature: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
					<Field label="结构化输出">
						<select
							value={draft.structuredOutput}
							onChange={(event) =>
								onUpdateDraft({
									structuredOutput: event.target
										.value as SettingsFormDraft["structuredOutput"],
								})
							}
							disabled={settingsBusy}
						>
							{STRUCTURED_OUTPUT_CHOICES.map((choice) => (
								<option key={choice.value} value={choice.value}>
									{choice.label}
								</option>
							))}
						</select>
					</Field>
					<Field label="思考档位">
						<select
							value={draft.reasoning}
							onChange={(event) =>
								onUpdateDraft({
									reasoning: event.target
										.value as SettingsFormDraft["reasoning"],
								})
							}
							disabled={settingsBusy}
						>
							{REASONING_CHOICES.map((choice) => (
								<option key={choice.value} value={choice.value}>
									{choice.label}
								</option>
							))}
						</select>
					</Field>
					<Field label="读取工具软上限">
						<input
							type="text"
							inputMode="numeric"
							value={draft.maxReadRounds}
							onChange={(event) =>
								onUpdateDraft({ maxReadRounds: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
					<Field label="知情者视角（留空为全知）">
						<input
							type="text"
							value={draft.viewpoint}
							onChange={(event) =>
								onUpdateDraft({ viewpoint: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
				</div>
			</section>
			<section className="director-section" aria-label="深回合">
				<header className="director-section-head">
					<h2>深回合</h2>
					<span className="ledger-tag">只用作防失控上限</span>
				</header>
				<div className="settings-grid">
					{DEEP_NUMBER_FIELDS.map((field) => (
						<Field key={field.key} label={field.label}>
							<input
								type="text"
								inputMode="numeric"
								value={draft.deep[field.key]}
								onChange={(event) =>
									onSetDeepNumber(field.key, event.target.value)
								}
								disabled={settingsBusy}
							/>
							{field.key === "deepTimeoutMs" &&
							Number(draft.deep.deepTimeoutMs) > 0 &&
							Number.isFinite(Number(draft.deep.deepTimeoutMs)) ? (
								<small className="muted">
									约{" "}
									{Math.round((Number(draft.deep.deepTimeoutMs) / 60000) * 10) /
										10}{" "}
									分钟
								</small>
							) : null}
						</Field>
					))}
				</div>
			</section>
			<section className="director-section" aria-label="角色与视角">
				<header className="director-section-head">
					<h2>角色与视角</h2>
				</header>
				<div className="settings-grid">
					<Field label="角色卡名称">
						<input
							type="text"
							value={draft.cardName}
							onChange={(event) =>
								onUpdateDraft({ cardName: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
					<Field label="玩家扮演">
						<input
							type="text"
							value={draft.persona}
							onChange={(event) =>
								onUpdateDraft({ persona: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
				</div>
				<Field label="角色卡提示词">
					<textarea
						rows={5}
						value={draft.characterPrompt}
						onChange={(event) =>
							onUpdateDraft({ characterPrompt: event.target.value })
						}
						disabled={settingsBusy}
					/>
				</Field>
			</section>
			<section className="director-section" aria-label="间隙后台">
				<header className="director-section-head">
					<h2>间隙后台</h2>
				</header>
				<label className="settings-check">
					<input
						type="checkbox"
						checked={draft.gapPassEnabled}
						onChange={(event) =>
							onUpdateDraft({ gapPassEnabled: event.target.checked })
						}
						disabled={settingsBusy}
					/>
					<span>用一次合并调用代替几个独立后台任务</span>
				</label>
				<div className="settings-grid">
					<Field label="可延后任务的间隙秒数">
						<input
							type="text"
							inputMode="numeric"
							value={draft.gapPlanSeconds}
							onChange={(event) =>
								onUpdateDraft({ gapPlanSeconds: event.target.value })
							}
							disabled={settingsBusy}
						/>
					</Field>
				</div>
			</section>
			{imageSection}
			<section className="director-section" aria-label="历史块策略">
				<header className="director-section-head">
					<h2>历史块策略</h2>
				</header>
				<div className="settings-grid">
					<Field label="更早楼层的渲染">
						<select
							value={draft.history.mode}
							onChange={(event) =>
								onUpdateDraft({
									history: {
										...draft.history,
										mode: event.target
											.value as SettingsFormDraft["history"]["mode"],
									},
								})
							}
							disabled={settingsBusy}
						>
							{HISTORY_MODE_CHOICES.map((choice) => (
								<option key={choice.value} value={choice.value}>
									{choice.label}
								</option>
							))}
						</select>
					</Field>
				</div>
				{draft.history.overrides.map((item, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: 覆盖条目按位置编辑，块名可能还没填
					<div className="settings-override" key={index}>
						<div className="plan-field-row">
							<Field label="块类型名">
								<input
									type="text"
									value={item.name}
									onChange={(event) =>
										onUpdateDraft({
											history: {
												...draft.history,
												overrides: draft.history.overrides.map(
													(entry, position) =>
														position === index
															? { ...entry, name: event.target.value }
															: entry,
												),
											},
										})
									}
									disabled={settingsBusy}
								/>
							</Field>
							<Field label="上下文策略">
								<select
									value={item.strategy}
									onChange={(event) =>
										onUpdateDraft({
											history: {
												...draft.history,
												overrides: draft.history.overrides.map(
													(entry, position) =>
														position === index
															? {
																	...entry,
																	strategy: event.target
																		.value as HistoryOverrideFormDraft["strategy"],
																}
															: entry,
												),
											},
										})
									}
									disabled={settingsBusy}
								>
									{HISTORY_STRATEGY_CHOICES.map((choice) => (
										<option key={choice.value} value={choice.value}>
											{choice.label}
										</option>
									))}
								</select>
							</Field>
							{item.strategy === "keep-depth" ? (
								<Field label="深度">
									<input
										type="text"
										inputMode="numeric"
										value={item.depth}
										onChange={(event) =>
											onUpdateDraft({
												history: {
													...draft.history,
													overrides: draft.history.overrides.map(
														(entry, position) =>
															position === index
																? { ...entry, depth: event.target.value }
																: entry,
													),
												},
											})
										}
										disabled={settingsBusy}
									/>
								</Field>
							) : null}
							<button
								type="button"
								className="plan-remove"
								onClick={() =>
									onUpdateDraft({
										history: {
											...draft.history,
											overrides: draft.history.overrides.filter(
												(_, position) => position !== index,
											),
										},
									})
								}
								disabled={settingsBusy}
							>
								移除覆盖
							</button>
						</div>
					</div>
				))}
				<button
					type="button"
					className="plan-add"
					onClick={() =>
						onUpdateDraft({
							history: {
								...draft.history,
								overrides: [
									...draft.history.overrides,
									{ name: "", strategy: "keep", depth: "" },
								],
							},
						})
					}
					disabled={settingsBusy}
				>
					添加块类型覆盖
				</button>
				<ul className="settings-summary">
					{describeHistoryPolicy(draft.history).map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			</section>
			<section className="director-section" aria-label="导演参数">
				<header className="director-section-head">
					<h2>导演参数</h2>
				</header>
				<div className="settings-grid">
					<Field label="导演模式">
						<select
							value={draft.director.mode}
							onChange={(event) =>
								onUpdateDirector({
									mode: event.target.value as DirectorFormDraft["mode"],
								})
							}
							disabled={settingsBusy}
						>
							{DIRECTOR_MODE_CHOICES.map((choice) => (
								<option key={choice.value} value={choice.value}>
									{choice.label}
								</option>
							))}
						</select>
					</Field>
					<Field label="序列拍强度">
						<select
							value={draft.director.intensity}
							onChange={(event) =>
								onUpdateDirector({
									intensity: event.target
										.value as DirectorFormDraft["intensity"],
								})
							}
							disabled={settingsBusy}
						>
							{DIRECTOR_INTENSITY_CHOICES.map((choice) => (
								<option key={choice.value} value={choice.value}>
									{choice.label}
								</option>
							))}
						</select>
					</Field>
					<Field label="开场强度">
						<select
							value={draft.director.openingIntensity}
							onChange={(event) =>
								onUpdateDirector({
									openingIntensity: event.target
										.value as DirectorFormDraft["openingIntensity"],
								})
							}
							disabled={settingsBusy}
						>
							{DIRECTOR_INTENSITY_CHOICES.map((choice) => (
								<option key={choice.value} value={choice.value}>
									{choice.label}
								</option>
							))}
						</select>
					</Field>
					<Field label="场景状态路径">
						<input
							type="text"
							value={draft.director.scenePath}
							onChange={(event) =>
								onUpdateDirector({ scenePath: event.target.value })
							}
							disabled={settingsBusy}
							placeholder="场景.地点"
						/>
					</Field>
					<Field label="张力状态路径">
						<input
							type="text"
							value={draft.director.tensionPath}
							onChange={(event) =>
								onUpdateDirector({ tensionPath: event.target.value })
							}
							disabled={settingsBusy}
							placeholder="张力"
						/>
					</Field>
				</div>
				<div className="settings-grid">
					{DIRECTOR_NUMBER_FIELDS.map((field) => (
						<Field key={field.key} label={field.label}>
							<input
								type="text"
								inputMode={field.integer ? "numeric" : "decimal"}
								value={draft.director.numbers[field.key]}
								onChange={(event) =>
									onSetDirectorNumber(field.key, event.target.value)
								}
								disabled={settingsBusy}
							/>
						</Field>
					))}
				</div>
			</section>
		</>
	);
}
