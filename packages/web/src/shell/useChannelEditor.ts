import type { ChannelsView } from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useToast } from "../lib/toast";
import {
	CHANNEL_PROVIDER_TEMPLATES,
	type ChannelApiFormat,
	type ChannelProviderTemplate,
	ENV_NAME_RE,
	type EditableChannel,
	type ProbeDiagnostic,
	buildChannelsUpdatePayload,
	classifyProbeDiagnostic,
	defaultEnvNameForChannel,
	isOnboardingNeeded,
	nextTemplateChannelId,
	readOnboardingDismissed,
	reorderFallbackList,
	resolveChannelViewModels,
	setOnboardingDismissed,
	templateToEditableChannel,
	toEditableChannels,
} from "./channels-helpers";

export function useChannelEditor(
	channels: ChannelsView | null,
	onChannelsChange: (next: ChannelsView) => void,
) {
	const toast = useToast();
	const [draftChannels, setDraftChannels] = useState<EditableChannel[]>(() =>
		toEditableChannels(channels),
	);
	const [selectedId, setSelectedId] = useState<string | null>(
		() => channels?.channels[0]?.id ?? null,
	);
	const [templateId, setTemplateId] = useState("deepseek");
	const [primaryModelId, setPrimaryModelId] = useState("");
	const [primaryMaxTokens, setPrimaryMaxTokens] = useState("8192");
	const [utilityModelId, setUtilityModelId] = useState("");
	const [fallbackOrder, setFallbackOrder] = useState<string[]>([]);
	const [keyDraft, setKeyDraft] = useState("");
	const [discoveredModels, setDiscoveredModels] = useState<readonly string[]>(
		[],
	);
	const [modelSearch, setModelSearch] = useState("");
	const [busy, setBusy] = useState<"key" | "models" | "save" | "probe" | null>(
		null,
	);
	const [probeDiagnostic, setProbeDiagnostic] =
		useState<ProbeDiagnostic | null>(null);
	const [localError, setLocalError] = useState<unknown>(null);
	const [saved, setSaved] = useState(false);
	const clearSaved = () => {
		setSaved(false);
	};

	useEffect(() => {
		if (channels === null) return;
		const nextEditable = toEditableChannels(channels);
		setDraftChannels(nextEditable);
		setSelectedId((prev) =>
			prev && nextEditable.some((c) => c.id === prev)
				? prev
				: (nextEditable[0]?.id ?? null),
		);
		const resolved = resolveChannelViewModels(channels);
		setPrimaryModelId(resolved.primaryModelId);
		setPrimaryMaxTokens(String(resolved.primaryMaxTokens));
		setUtilityModelId(resolved.utilityModelId);
		setFallbackOrder(resolved.fallbackOrder);
	}, [channels]);

	const selected = draftChannels.find((ch) => ch.id === selectedId) ?? null;
	const filteredModels = useMemo(() => {
		const q = modelSearch.trim().toLowerCase();
		return q
			? discoveredModels.filter((m) => m.toLowerCase().includes(q))
			: discoveredModels;
	}, [discoveredModels, modelSearch]);

	const patchSelected = (patch: Partial<EditableChannel>) => {
		if (!selected) return;
		const oldId = selected.id;
		const nextId = patch.id ?? oldId;
		setDraftChannels((list) =>
			list.map((ch) => (ch.id === oldId ? { ...ch, ...patch } : ch)),
		);
		if (nextId !== oldId) {
			setSelectedId(nextId);
			setFallbackOrder((o) => o.map((id) => (id === oldId ? nextId : id)));
		}
	};

	const addChannel = () => {
		setLocalError(null);
		const { tpl, id } = nextTemplateChannelId(templateId, draftChannels);
		setDraftChannels((prev) => [...prev, templateToEditableChannel(tpl, id)]);
		setFallbackOrder((prev) => [...prev, id]);
		setSelectedId(id);
		setKeyDraft("");
		setDiscoveredModels([]);
		if (!primaryModelId.trim()) setPrimaryModelId(tpl.defaultModel);
		if (!utilityModelId.trim()) setUtilityModelId(tpl.defaultUtilityModel);
	};

	const deleteChannel = (id: string) => {
		setLocalError(null);
		const remaining = draftChannels.filter((c) => c.id !== id);
		setDraftChannels(remaining);
		setFallbackOrder((prev) => prev.filter((item) => item !== id));
		if (selectedId === id) setSelectedId(remaining[0]?.id ?? null);
	};

	const savePendingKeyIfAny = async (
		target: EditableChannel,
	): Promise<readonly EditableChannel[]> => {
		const trimmed = keyDraft.trim();
		if (!trimmed) return draftChannels;
		const envName =
			target.apiKeyEnv.trim() || defaultEnvNameForChannel(target.id);
		if (!ENV_NAME_RE.test(envName)) {
			throw new Error(
				"环境变量名需为大写字母开头的字母/数字/下划线（2-64 位）",
			);
		}
		await api.saveChannelKey(envName, trimmed);
		setKeyDraft("");
		const next = draftChannels.map((ch) =>
			ch.id === target.id ? { ...ch, apiKeyEnv: envName, apiKeySet: true } : ch,
		);
		setDraftChannels(next);
		return next;
	};

	const saveKey = async () => {
		if (!selected) return;
		setLocalError(null);
		if (!keyDraft.trim()) {
			setLocalError(new Error("请输入要保存的 API 密钥"));
			return;
		}
		setBusy("key");
		try {
			const next = await savePendingKeyIfAny(selected);
			const envName = next.find((c) => c.id === selected.id)?.apiKeyEnv ?? "";
			toast(`已加密保存密钥引用 ${envName}`);
		} catch (err) {
			setLocalError(err);
		} finally {
			setBusy(null);
		}
	};

	const fetchModels = async () => {
		if (!selected) return;
		setLocalError(null);
		setBusy("models");
		try {
			const next = await savePendingKeyIfAny(selected);
			const activeCh = next.find((c) => c.id === selected.id) ?? selected;
			const models = await api.listChannelModels({
				api: activeCh.api,
				baseUrl: activeCh.baseUrl.trim(),
				apiKeyEnv: activeCh.apiKeyEnv.trim(),
			});
			setDiscoveredModels(models);
			if (models.length > 0 && !primaryModelId.trim()) {
				setPrimaryModelId(models[0] ?? "");
			}
			toast(
				models.length > 0
					? `已获取 ${models.length} 个可用模型`
					: "接口返回为空模型列表，可手动输入模型 ID",
			);
		} catch (err) {
			setLocalError(err);
		} finally {
			setBusy(null);
		}
	};

	const commitChannels = async (): Promise<ChannelsView> => {
		const latest = selected
			? await savePendingKeyIfAny(selected)
			: draftChannels;
		const payload = buildChannelsUpdatePayload({
			existing: channels,
			draftChannels: latest,
			primaryModelId,
			primaryMaxTokens,
			utilityModelId,
			fallbackOrder,
		});
		const updated = await api.updateChannels(payload);
		onChannelsChange(updated);
		return updated;
	};

	/** 渠道卡片保存：频率按原文校验，非法值不提交也不显示已保存。 */
	const saveChannelCards = async (
		cards: readonly {
			readonly id: string;
			readonly requestsPerMinute: string;
			readonly autoContinueOnTruncation: boolean;
		}[],
	): Promise<void> => {
		setLocalError(null);
		setSaved(false);
		const patches = new Map<
			string,
			{ requestsPerMinute: number; autoContinueOnTruncation: boolean }
		>();
		for (const card of cards) {
			const text = card.requestsPerMinute.trim();
			if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
				setLocalError(
					new Error(`渠道 ${card.id} 的每分钟请求数必须是不小于 0 的整数`),
				);
				return;
			}
			patches.set(card.id, {
				requestsPerMinute: Number(text),
				autoContinueOnTruncation: card.autoContinueOnTruncation,
			});
		}
		const nextDraft = draftChannels.map((ch) => {
			const patch = patches.get(ch.id);
			return patch === undefined ? ch : { ...ch, ...patch };
		});
		setDraftChannels(nextDraft);
		setBusy("save");
		try {
			const updated = await api.updateChannels(
				buildChannelsUpdatePayload({
					existing: channels,
					draftChannels: nextDraft,
					primaryModelId,
					primaryMaxTokens,
					utilityModelId,
					fallbackOrder,
				}),
			);
			onChannelsChange(updated);
			setSaved(true);
			toast("渠道配置已保存");
		} catch (err) {
			setLocalError(err);
		} finally {
			setBusy(null);
		}
	};

	const probe = async () => {
		if (!selected) return;
		setLocalError(null);
		setBusy("probe");
		try {
			const saved = await commitChannels();
			const alias = saved.roles.writer ?? saved.models[0]?.alias ?? "main";
			const res = await api.probeChannel({ alias, channel: selected.id });
			setProbeDiagnostic(classifyProbeDiagnostic({ result: res }));
			onChannelsChange(await api.getChannels({ force: true }));
		} catch (err) {
			setProbeDiagnostic(classifyProbeDiagnostic({ error: err }));
		} finally {
			setBusy(null);
		}
	};

	const moveFallback = (index: number, delta: -1 | 1) => {
		setFallbackOrder((o) => reorderFallbackList(o, index, delta));
	};

	return {
		draftChannels,
		selected,
		selectChannel: (id: string) => {
			setSelectedId(id);
			setKeyDraft("");
		},
		templateId,
		setTemplateId,
		primaryModelId,
		setPrimaryModelId,
		primaryMaxTokens,
		setPrimaryMaxTokens,
		utilityModelId,
		setUtilityModelId,
		fallbackOrder,
		keyDraft,
		setKeyDraft,
		discoveredModels,
		filteredModels,
		modelSearch,
		setModelSearch,
		busy,
		probeDiagnostic,
		localError,
		saved,
		clearSaved,
		saveChannelCards,
		patchSelected,
		addChannel,
		deleteChannel,
		saveKey,
		fetchModels,
		probe,
		moveFallback,
	};
}

export function useOnboardingWizard(channels: ChannelsView | null | undefined) {
	const [dismissed, setDismissed] = useState(readOnboardingDismissed);
	const [manualOpen, setManualOpen] = useState<boolean | null>(null);
	const needed = isOnboardingNeeded(channels);
	const open = manualOpen !== null ? manualOpen : !dismissed && needed;
	return {
		open,
		needed,
		dismissed,
		openWizard: () => setManualOpen(true),
		dismissWizard: () => {
			setOnboardingDismissed(true);
			setDismissed(true);
			setManualOpen(false);
		},
		completeWizard: () => {
			setOnboardingDismissed(false);
			setDismissed(false);
			setManualOpen(false);
		},
	};
}

export function useWizardFlow(
	channels: ChannelsView | null,
	onClose: () => void,
	onComplete?: (updated: ChannelsView) => void,
) {
	const toast = useToast();
	const [step, setStep] = useState<1 | 2 | 3>(1);
	const [tpl, setTpl] = useState<ChannelProviderTemplate>(
		CHANNEL_PROVIDER_TEMPLATES[2] ?? CHANNEL_PROVIDER_TEMPLATES[0],
	);
	const [apiFormat, setApiFormat] = useState<ChannelApiFormat>(tpl.api);
	const [baseUrl, setBaseUrl] = useState(tpl.baseUrl);
	const [keyDraft, setKeyDraft] = useState("");
	const [keySaved, setKeySaved] = useState(!tpl.requiresKey);
	const [modelId, setModelId] = useState(tpl.defaultModel);
	const [models, setModels] = useState<readonly string[]>([]);
	const [modelFilter, setModelFilter] = useState("");
	const [savedView, setSavedView] = useState<ChannelsView | null>(null);
	const [busy, setBusy] = useState<"key" | "models" | "save" | "probe" | null>(
		null,
	);
	const [probeDiag, setProbeDiag] = useState<ProbeDiagnostic | null>(null);
	const [error, setError] = useState<unknown>(null);

	const filteredModels = useMemo(() => {
		const q = modelFilter.trim().toLowerCase();
		return q ? models.filter((m) => m.toLowerCase().includes(q)) : models;
	}, [models, modelFilter]);

	const envName = tpl.requiresKey ? defaultEnvNameForChannel(tpl.id) : "";

	const selectProvider = (nextTpl: ChannelProviderTemplate) => {
		setTpl(nextTpl);
		setApiFormat(nextTpl.api);
		setBaseUrl(nextTpl.baseUrl);
		setModelId(nextTpl.defaultModel);
		setKeyDraft("");
		setKeySaved(!nextTpl.requiresKey);
		setModels([]);
		setProbeDiag(null);
		setError(null);
	};

	const ensureKeySaved = async (): Promise<boolean> => {
		const trimmed = keyDraft.trim();
		if (!trimmed) return keySaved;
		if (!ENV_NAME_RE.test(envName)) throw new Error("环境变量名格式不合法");
		await api.saveChannelKey(envName, trimmed);
		setKeyDraft("");
		setKeySaved(true);
		return true;
	};

	const saveKeyOnly = async () => {
		setError(null);
		setBusy("key");
		try {
			if (await ensureKeySaved()) toast(`已加密保存密钥（${envName}）`);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(null);
		}
	};

	const fetchModels = async () => {
		setError(null);
		setBusy("models");
		try {
			await ensureKeySaved();
			const list = await api.listChannelModels({
				api: apiFormat,
				baseUrl: baseUrl.trim(),
				apiKeyEnv: envName,
			});
			setModels(list);
			if (list.length > 0) setModelId(list[0] ?? modelId);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(null);
		}
	};

	const commitChannel = async (): Promise<ChannelsView> => {
		const hasKey = await ensureKeySaved();
		if (tpl.requiresKey && !hasKey) throw new Error("请先填入并保存 API 密钥");
		const existing = toEditableChannels(channels);
		const merged = [
			...existing.filter((c) => c.id !== tpl.id),
			{
				...templateToEditableChannel(tpl, tpl.id),
				api: apiFormat,
				baseUrl: baseUrl.trim(),
				apiKeyEnv: envName,
				apiKeySet: true,
			},
		];
		const payload = buildChannelsUpdatePayload({
			existing: channels,
			draftChannels: merged,
			primaryModelId: modelId.trim() || tpl.defaultModel,
			utilityModelId: modelId.trim() || tpl.defaultUtilityModel,
			fallbackOrder: merged.map((c) => c.id),
		});
		const updated = await api.updateChannels(payload);
		setSavedView(updated);
		return updated;
	};

	const nextToProbe = async () => {
		setError(null);
		setBusy("save");
		try {
			await commitChannel();
			setStep(3);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(null);
		}
	};

	const probe = async () => {
		setError(null);
		setBusy("probe");
		try {
			const view = savedView ?? (await commitChannel());
			const alias = view.roles.writer ?? view.models[0]?.alias ?? "main";
			const res = await api.probeChannel({ alias, channel: tpl.id });
			setProbeDiag(classifyProbeDiagnostic({ result: res }));
		} catch (err) {
			setProbeDiag(classifyProbeDiagnostic({ error: err }));
		} finally {
			setBusy(null);
		}
	};

	const finish = async () => {
		setError(null);
		setBusy("save");
		try {
			const updated = savedView ?? (await commitChannel());
			toast("模型连接配置完成，欢迎开始故事");
			onComplete?.(updated);
			onClose();
		} catch (err) {
			setError(err);
		} finally {
			setBusy(null);
		}
	};

	return {
		step,
		setStep,
		tpl,
		apiFormat,
		setApiFormat,
		baseUrl,
		setBaseUrl,
		keyDraft,
		setKeyDraft,
		keySaved,
		modelId,
		setModelId,
		models,
		filteredModels,
		modelFilter,
		setModelFilter,
		busy,
		probeDiag,
		error,
		selectProvider,
		saveKeyOnly,
		fetchModels,
		nextToProbe,
		probe,
		finish,
	};
}
