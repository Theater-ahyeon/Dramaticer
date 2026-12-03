// 偏好信号数据契约与纯校验已下沉至 L0 domain/preferences.ts，此处原样重导出以兼容全部调用方。
export {
	CARD_DECISIONS,
	type CardDecision,
	type CardDecisionPreferencePayload,
	type ChoicePreferencePayload,
	type EditPreferencePayload,
	type ListPreferenceEventsOptions,
	type NewPreferenceEventInput,
	PREFERENCE_EVENT_KINDS,
	type PreferenceEvent,
	type PreferenceEventKind,
	type PreferenceEventPayload,
	type SwipePreferencePayload,
	assertPreferencePayload,
	isCardDecision,
	isPreferenceEventKind,
} from "../domain/preferences.js";
