import type {
	CharacterProfileDto,
	GroupChatStrategy,
	LivingWorldStateView,
	NextGroupChatSpeakerResponse,
	StoryCastMemberDto,
	StoryEntitiesView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, groupChatApi } from "../../api";
import { assetsApi } from "../../api/assets";
import { ErrorNotice } from "../../components/ErrorNotice";
import { NEXT_TESTIDS } from "../../lib/testids";
import { useToast } from "../../lib/toast";
import { GroupChatPanel } from "./GroupChatPanel";
import { LivingWorldProposalsTab } from "./LivingWorldProposalsTab";

export type LivingWorldSubTab = "proposals" | "group-chat";

export interface LivingWorldPanelProps {
	readonly storyId: string;
	readonly initialTab?: LivingWorldSubTab;
	readonly onClose?: () => void;
}

/**
 * 活体世界幕后提案与多卡群聊面板（Wave 3 懒加载分包，D2 零 shell 导入，<= 450 行）。
 */
export function LivingWorldPanel({
	storyId,
	initialTab = "proposals",
	onClose,
}: LivingWorldPanelProps) {
	const toast = useToast();
	const [activeTab, setActiveTab] = useState<LivingWorldSubTab>(initialTab);
	const [error, setError] = useState<unknown>(null);

	const [livingWorld, setLivingWorld] = useState<LivingWorldStateView | null>(
		null,
	);
	const [loadingWorld, setLoadingWorld] = useState(false);
	const [busyWorld, setBusyWorld] = useState(false);

	const [castLoaded, setCastLoaded] = useState(false);
	const [loadingCast, setLoadingCast] = useState(false);
	const [busyCast, setBusyCast] = useState(false);
	const [members, setMembers] = useState<readonly StoryCastMemberDto[]>([]);
	const [profiles, setProfiles] = useState<readonly CharacterProfileDto[]>([]);
	const [entities, setEntities] = useState<StoryEntitiesView["entities"]>([]);
	const [addProfileId, setAddProfileId] = useState("");
	const [addEntityId, setAddEntityId] = useState("");
	const [strategy, setStrategy] = useState<GroupChatStrategy>("round_robin");
	const [manualProfileId, setManualProfileId] = useState("");
	const [excludeLastSpeaker, setExcludeLastSpeaker] = useState(true);
	const [scheduledSpeaker, setScheduledSpeaker] =
		useState<NextGroupChatSpeakerResponse | null>(null);

	const loadLivingWorld = useCallback(async () => {
		if (!storyId) return;
		setLoadingWorld(true);
		setError(null);
		try {
			setLivingWorld(await api.getLivingWorld(storyId));
		} catch (err) {
			setError(err);
		} finally {
			setLoadingWorld(false);
		}
	}, [storyId]);

	const loadGroupChat = useCallback(async () => {
		if (!storyId) return;
		setLoadingCast(true);
		setError(null);
		try {
			const [castRes, profilesRes, entitiesRes] = await Promise.all([
				groupChatApi.listCastMembers(storyId),
				assetsApi.listCharacterProfiles(),
				api.getEntities(storyId),
			]);
			setMembers(castRes.members);
			setProfiles(profilesRes.profiles);
			setEntities(entitiesRes.entities);
			setCastLoaded(true);
		} catch (err) {
			setError(err);
		} finally {
			setLoadingCast(false);
		}
	}, [storyId]);

	useEffect(() => {
		setCastLoaded(false);
		setScheduledSpeaker(null);
		void loadLivingWorld();
	}, [loadLivingWorld]);

	useEffect(() => {
		if (activeTab === "group-chat" && !castLoaded) {
			void loadGroupChat();
		}
	}, [activeTab, castLoaded, loadGroupChat]);

	const profileById = useMemo(
		() => new Map(profiles.map((p) => [p.id, p] as const)),
		[profiles],
	);
	const entityById = useMemo(
		() => new Map(entities.map((e) => [e.id, e] as const)),
		[entities],
	);
	const availableProfiles = useMemo(() => {
		const joined = new Set(members.map((m) => m.profileId));
		return profiles.filter((p) => !joined.has(p.id));
	}, [members, profiles]);

	useEffect(() => {
		if (!addProfileId && availableProfiles[0]) {
			setAddProfileId(availableProfiles[0].id);
		}
	}, [addProfileId, availableProfiles]);

	useEffect(() => {
		if (!manualProfileId && members[0]) {
			setManualProfileId(members[0].profileId);
		}
	}, [manualProfileId, members]);

	const handleBeatAction = async (
		beatId: string,
		action: "surface" | "dismiss",
	) => {
		if (busyWorld) return;
		setBusyWorld(true);
		setError(null);
		try {
			setLivingWorld(await api.updateWorldBeat(storyId, beatId, { action }));
			toast(action === "surface" ? "已批准引入剧情" : "已忽略该幕后提案");
		} catch (err) {
			setError(err);
		} finally {
			setBusyWorld(false);
		}
	};

	const handleTogglePause = async () => {
		if (!livingWorld || busyWorld) return;
		const nextPaused = !(livingWorld.paused === true);
		setBusyWorld(true);
		setError(null);
		try {
			setLivingWorld(
				await api.setLivingWorldPaused(storyId, { paused: nextPaused }),
			);
			toast(nextPaused ? "已暂停幕后推演" : "已恢复幕后推演");
		} catch (err) {
			setError(err);
		} finally {
			setBusyWorld(false);
		}
	};

	const handleAddMember = async () => {
		if (!addProfileId || busyCast) return;
		setBusyCast(true);
		setError(null);
		try {
			const res = await groupChatApi.upsertCastMember(storyId, addProfileId, {
				profileId: addProfileId,
				entityId: addEntityId || null,
				talkativeness: 0.5,
				muted: false,
				sortOrder: members.length,
				triggerKeywords: [],
			});
			setMembers((prev) =>
				[
					...prev.filter((m) => m.profileId !== res.member.profileId),
					res.member,
				].sort((a, b) => a.sortOrder - b.sortOrder),
			);
			setAddProfileId("");
			setAddEntityId("");
			toast("已加入群聊演职员表");
		} catch (err) {
			setError(err);
		} finally {
			setBusyCast(false);
		}
	};

	const handleUpdateMember = async (
		member: StoryCastMemberDto,
		patch: Partial<
			Pick<
				StoryCastMemberDto,
				"entityId" | "talkativeness" | "muted" | "triggerKeywords"
			>
		>,
	) => {
		if (busyCast) return;
		setBusyCast(true);
		setError(null);
		try {
			const res = await groupChatApi.upsertCastMember(
				storyId,
				member.profileId,
				{
					profileId: member.profileId,
					entityId:
						patch.entityId !== undefined ? patch.entityId : member.entityId,
					talkativeness: patch.talkativeness ?? member.talkativeness,
					muted: patch.muted ?? member.muted,
					sortOrder: member.sortOrder,
					triggerKeywords: patch.triggerKeywords ?? member.triggerKeywords,
				},
			);
			setMembers((prev) =>
				prev.map((m) =>
					m.profileId === res.member.profileId ? res.member : m,
				),
			);
		} catch (err) {
			setError(err);
		} finally {
			setBusyCast(false);
		}
	};

	const handleMoveMember = async (index: number, delta: -1 | 1) => {
		const target = index + delta;
		if (target < 0 || target >= members.length || busyCast) return;
		const reordered = [...members];
		const [moved] = reordered.splice(index, 1);
		if (!moved) return;
		reordered.splice(target, 0, moved);
		setBusyCast(true);
		setError(null);
		try {
			const res = await groupChatApi.replaceCastMembers(
				storyId,
				reordered.map((m, idx) => ({
					profileId: m.profileId,
					entityId: m.entityId,
					talkativeness: m.talkativeness,
					muted: m.muted,
					sortOrder: idx,
					triggerKeywords: m.triggerKeywords,
				})),
			);
			setMembers(res.members);
		} catch (err) {
			setError(err);
		} finally {
			setBusyCast(false);
		}
	};

	const handleRemoveMember = async (profileId: string) => {
		if (busyCast) return;
		setBusyCast(true);
		setError(null);
		try {
			await groupChatApi.removeCastMember(storyId, profileId);
			setMembers((prev) => prev.filter((m) => m.profileId !== profileId));
			toast("已从群聊移出角色");
		} catch (err) {
			setError(err);
		} finally {
			setBusyCast(false);
		}
	};

	const handleScheduleNext = async () => {
		if (busyCast || members.length === 0) return;
		setBusyCast(true);
		setError(null);
		try {
			setScheduledSpeaker(
				await groupChatApi.selectNextSpeaker(storyId, {
					strategy,
					...(strategy === "manual_call" && manualProfileId
						? { profileId: manualProfileId }
						: {}),
					excludeLastSpeaker,
				}),
			);
		} catch (err) {
			setError(err);
		} finally {
			setBusyCast(false);
		}
	};

	const pendingCount = (livingWorld?.beats ?? []).filter(
		(b) => b.status === "pending",
	).length;

	return (
		<section
			className="next-card next-stack"
			aria-label="活体世界与多卡群聊"
			data-testid={NEXT_TESTIDS.livingWorldPanel}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-stack" style={{ gap: "2px" }}>
					<strong>活体世界与多卡群聊</strong>
					<span className="next-muted">
						管理幕后人物动向提案与多角色防串戏群聊调度
					</span>
				</div>
				{onClose ? (
					<button
						type="button"
						className="next-btn next-btn-ghost"
						onClick={onClose}
					>
						收起
					</button>
				) : null}
			</div>

			<div className="next-tabs" role="tablist" aria-label="活体世界子页签">
				<button
					type="button"
					role="tab"
					className="next-tab"
					aria-selected={activeTab === "proposals"}
					data-testid={NEXT_TESTIDS.livingWorldTabProposals}
					onClick={() => setActiveTab("proposals")}
				>
					幕后提案（{pendingCount}）
				</button>
				<button
					type="button"
					role="tab"
					className="next-tab"
					aria-selected={activeTab === "group-chat"}
					data-testid={NEXT_TESTIDS.livingWorldTabGroupChat}
					onClick={() => setActiveTab("group-chat")}
				>
					多卡群聊（{members.length}）
				</button>
			</div>

			<ErrorNotice error={error} />

			{activeTab === "proposals" ? (
				<LivingWorldProposalsTab
					livingWorld={livingWorld}
					loading={loadingWorld}
					busy={busyWorld}
					onBeatAction={(id, act) => void handleBeatAction(id, act)}
					onTogglePause={() => void handleTogglePause()}
				/>
			) : null}

			{activeTab === "group-chat" ? (
				<GroupChatPanel
					loading={loadingCast}
					busy={busyCast}
					members={members}
					availableProfiles={availableProfiles}
					profileById={profileById}
					entities={entities}
					entityById={entityById}
					addProfileId={addProfileId}
					addEntityId={addEntityId}
					strategy={strategy}
					manualProfileId={manualProfileId}
					excludeLastSpeaker={excludeLastSpeaker}
					scheduledSpeaker={scheduledSpeaker}
					onChangeAddProfileId={setAddProfileId}
					onChangeAddEntityId={setAddEntityId}
					onChangeStrategy={setStrategy}
					onChangeManualProfileId={setManualProfileId}
					onChangeExcludeLastSpeaker={setExcludeLastSpeaker}
					onAddMember={() => void handleAddMember()}
					onUpdateMember={(m, p) => void handleUpdateMember(m, p)}
					onMoveMember={(idx, d) => void handleMoveMember(idx, d)}
					onRemoveMember={(pid) => void handleRemoveMember(pid)}
					onScheduleNext={() => void handleScheduleNext()}
				/>
			) : null}
		</section>
	);
}
