import type {
	CharacterProfileDto,
	GroupChatStrategy,
	NextGroupChatSpeakerResponse,
	StoryCastMemberDto,
	StoryEntitiesView,
} from "@dramaticer/protocol";
import { NEXT_TESTIDS } from "../../lib/testids";

type StoryEntityItem = StoryEntitiesView["entities"][number];

const STRATEGY_OPTIONS: readonly {
	readonly value: GroupChatStrategy;
	readonly label: string;
}[] = [
	{ value: "round_robin", label: "按序轮询（round-robin）" },
	{ value: "random_pool", label: "发言权重随机（weighted）" },
	{ value: "natural", label: "自然关键词接力" },
	{ value: "manual_call", label: "手动点名" },
];

export interface GroupChatPanelProps {
	readonly loading: boolean;
	readonly busy: boolean;
	readonly members: readonly StoryCastMemberDto[];
	readonly availableProfiles: readonly CharacterProfileDto[];
	readonly profileById: ReadonlyMap<string, CharacterProfileDto>;
	readonly entities: readonly StoryEntityItem[];
	readonly entityById: ReadonlyMap<string, StoryEntityItem>;
	readonly addProfileId: string;
	readonly addEntityId: string;
	readonly strategy: GroupChatStrategy;
	readonly manualProfileId: string;
	readonly excludeLastSpeaker: boolean;
	readonly scheduledSpeaker: NextGroupChatSpeakerResponse | null;
	readonly onChangeAddProfileId: (id: string) => void;
	readonly onChangeAddEntityId: (id: string) => void;
	readonly onChangeStrategy: (strategy: GroupChatStrategy) => void;
	readonly onChangeManualProfileId: (id: string) => void;
	readonly onChangeExcludeLastSpeaker: (checked: boolean) => void;
	readonly onAddMember: () => void;
	readonly onUpdateMember: (
		member: StoryCastMemberDto,
		patch: Partial<
			Pick<
				StoryCastMemberDto,
				"entityId" | "talkativeness" | "muted" | "triggerKeywords"
			>
		>,
	) => void;
	readonly onMoveMember: (index: number, delta: -1 | 1) => void;
	readonly onRemoveMember: (profileId: string) => void;
	readonly onScheduleNext: () => void;
}

/** 多卡群聊演职员管理、防串戏实体隔离与发言调度视图（D2 零 shell 导入）。 */
export function GroupChatPanel(props: GroupChatPanelProps) {
	const {
		loading,
		busy,
		members,
		availableProfiles,
		profileById,
		entities,
		entityById,
		addProfileId,
		addEntityId,
		strategy,
		manualProfileId,
		excludeLastSpeaker,
		scheduledSpeaker,
	} = props;

	return (
		<div className="next-stack">
			{loading ? <p className="next-muted">正在读取群聊成员…</p> : null}

			<div className="next-stack" style={{ gap: "6px" }}>
				<strong>添加群聊角色与防串戏实体绑定</strong>
				<div className="next-row">
					<select
						className="next-select"
						style={{ flex: 1 }}
						aria-label="选择角色档案"
						value={addProfileId}
						data-testid={NEXT_TESTIDS.groupChatAddProfileSelect}
						onChange={(e) => props.onChangeAddProfileId(e.target.value)}
					>
						<option value="">选择角色档案…</option>
						{availableProfiles.map((p) => (
							<option key={p.id} value={p.id}>
								{p.name}
							</option>
						))}
					</select>
					<select
						className="next-select"
						style={{ flex: 1 }}
						aria-label="绑定认知隔离实体"
						value={addEntityId}
						data-testid={NEXT_TESTIDS.groupChatAddEntitySelect}
						onChange={(e) => props.onChangeAddEntityId(e.target.value)}
					>
						<option value="">不绑定实体（默认视角）</option>
						{entities.map((ent) => (
							<option key={ent.id} value={ent.id}>
								{ent.name}
							</option>
						))}
					</select>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy || !addProfileId}
						data-testid={NEXT_TESTIDS.groupChatAddBtn}
						onClick={props.onAddMember}
					>
						加入群聊
					</button>
				</div>
			</div>

			<div className="next-stack" style={{ gap: "6px" }}>
				<strong>演职员表与隔离边界（{members.length}）</strong>
				{members.length === 0 ? (
					<p className="next-muted">尚未加入群聊角色</p>
				) : (
					members.map((member, idx) => {
						const profileName =
							profileById.get(member.profileId)?.name ?? member.profileId;
						const linkedEntity = member.entityId
							? (entityById.get(member.entityId)?.name ?? member.entityId)
							: null;
						return (
							<div
								key={member.profileId}
								className="next-card next-stack"
								style={{ padding: "8px 10px", gap: "6px" }}
								data-testid={`${NEXT_TESTIDS.groupChatMemberPrefix}${member.profileId}`}
							>
								<div
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<span>
										<strong>
											#{idx + 1} {profileName}
										</strong>{" "}
										{linkedEntity ? (
											<span className="next-badge">
												隔离实体：{linkedEntity}
											</span>
										) : null}
									</span>
									<div className="next-row">
										<button
											type="button"
											className="next-btn next-btn-ghost"
											disabled={busy || idx === 0}
											onClick={() => props.onMoveMember(idx, -1)}
										>
											上移
										</button>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											disabled={busy || idx === members.length - 1}
											onClick={() => props.onMoveMember(idx, 1)}
										>
											下移
										</button>
										<button
											type="button"
											className="next-btn"
											disabled={busy}
											data-testid={`${NEXT_TESTIDS.groupChatMutePrefix}${member.profileId}`}
											onClick={() =>
												props.onUpdateMember(member, { muted: !member.muted })
											}
										>
											{member.muted ? "解除静音" : "静音"}
										</button>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											disabled={busy}
											data-testid={`${NEXT_TESTIDS.groupChatRemovePrefix}${member.profileId}`}
											onClick={() => props.onRemoveMember(member.profileId)}
										>
											移出
										</button>
									</div>
								</div>
								<div className="next-row">
									<label className="next-muted">
										防串戏实体
										<select
											className="next-select"
											value={member.entityId ?? ""}
											onChange={(e) =>
												props.onUpdateMember(member, {
													entityId: e.target.value || null,
												})
											}
										>
											<option value="">未绑定</option>
											{entities.map((ent) => (
												<option key={ent.id} value={ent.id}>
													{ent.name}
												</option>
											))}
										</select>
									</label>
									<label className="next-muted">
										发言权重（{member.talkativeness.toFixed(1)}）
										<input
											type="number"
											className="next-input"
											min={0}
											max={1}
											step={0.1}
											value={member.talkativeness}
											onChange={(e) => {
												const v = Number(e.target.value);
												if (Number.isFinite(v) && v >= 0 && v <= 1) {
													props.onUpdateMember(member, { talkativeness: v });
												}
											}}
										/>
									</label>
								</div>
							</div>
						);
					})
				)}
			</div>

			<div
				className="next-card next-stack"
				style={{ padding: "10px", gap: "8px", background: "var(--raise)" }}
			>
				<strong>发言调度与防串戏规则</strong>
				<p className="next-muted" style={{ margin: 0 }}>
					按关联实体（entity_id）隔离秘密与未在场私语，并为每位角色保持独立前缀缓存键。
				</p>
				<div className="next-row">
					<select
						className="next-select"
						style={{ flex: 1 }}
						aria-label="发言调度策略"
						value={strategy}
						data-testid={NEXT_TESTIDS.groupChatStrategySelect}
						onChange={(e) =>
							props.onChangeStrategy(e.target.value as GroupChatStrategy)
						}
					>
						{STRATEGY_OPTIONS.map((opt) => (
							<option key={opt.value} value={opt.value}>
								{opt.label}
							</option>
						))}
					</select>
					{strategy === "manual_call" ? (
						<select
							className="next-select"
							style={{ flex: 1 }}
							aria-label="手动点名角色"
							value={manualProfileId}
							data-testid={NEXT_TESTIDS.groupChatManualSelect}
							onChange={(e) => props.onChangeManualProfileId(e.target.value)}
						>
							{members.map((m) => (
								<option key={m.profileId} value={m.profileId}>
									{profileById.get(m.profileId)?.name ?? m.profileId}
								</option>
							))}
						</select>
					) : null}
				</div>
				<label className="next-row">
					<input
						type="checkbox"
						checked={excludeLastSpeaker}
						data-testid={NEXT_TESTIDS.groupChatExcludeLastCheck}
						onChange={(e) => props.onChangeExcludeLastSpeaker(e.target.checked)}
					/>
					<span>防连麦串戏：多角色时避开刚发言的角色</span>
				</label>
				<div className="next-row">
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy || members.length === 0}
						data-testid={NEXT_TESTIDS.groupChatScheduleBtn}
						onClick={props.onScheduleNext}
					>
						调度下一位发言角色
					</button>
				</div>
				{scheduledSpeaker ? (
					<output
						className="next-card"
						style={{ padding: "8px 10px" }}
						data-testid={NEXT_TESTIDS.groupChatScheduleResult}
					>
						<strong>下一位：{scheduledSpeaker.displayName}</strong>
						<div className="next-muted">
							策略：{scheduledSpeaker.strategy} · 依据：
							{scheduledSpeaker.reason} · 缓存键：
							{scheduledSpeaker.promptCacheKey}
						</div>
					</output>
				) : null}
			</div>
		</div>
	);
}
