/**
 * 新壳（`?ui=next`）交互地标唯一 testid 契约（Wave 2 门禁）：
 * 所有组件、单元测试与 Playwright E2E 必须从本文件引用，禁止手写散落字符串。
 */

export const NEXT_TESTIDS = Object.freeze({
	// 外壳与 3+1 主导航（U1）
	shellRoot: "next-shell-root",
	navBar: "next-nav-bar",
	navShelf: "next-nav-shelf",
	navStory: "next-nav-story",
	navAssets: "next-nav-assets",
	navSettings: "next-nav-settings",
	paletteTrigger: "next-palette-trigger",
	paletteDialog: "next-palette-dialog",
	paletteInput: "next-palette-input",
	paletteItemPrefix: "next-palette-item-",

	// 书架与 R4 首 3 分钟开局流
	shelfView: "next-shelf-view",
	shelfTabStories: "next-shelf-tab-stories",
	shelfTabCanon: "next-shelf-tab-canon",
	shelfSearchInput: "next-shelf-search-input",
	shelfSearchResults: "next-shelf-search-results",
	shelfNewStoryTitle: "next-shelf-new-title",
	shelfNewStorySubmit: "next-shelf-new-submit",
	shelfDemoBtn: "next-shelf-demo-btn",
	shelfStoryCardPrefix: "next-shelf-story-",
	shelfCanonList: "next-shelf-canon-list",
	onboardingPreviewCard: "next-onboarding-preview-card",
	onboardingFloorZero: "next-onboarding-floor-zero",
	onboardingPresetPrefix: "next-onboarding-preset-",
	onboardingStartBtn: "next-onboarding-start-btn",

	// 故事页顶栏、上下文胶囊、健康告警与排版（U6 / U7 / U8）
	playView: "next-play-view",
	playTopbar: "next-play-topbar",
	contextCapsule: "next-context-capsule",
	branchDropdownBtn: "next-branch-dropdown-btn",
	branchDropdownMenu: "next-branch-dropdown-menu",
	branchOptionPrefix: "next-branch-option-",
	branchCompareBtn: "next-branch-compare-btn",
	branchCompareDialog: "next-branch-compare-dialog",
	canonTrackBadge: "next-canon-track-badge",
	healthAlertBanner: "next-health-alert-banner",
	stageToggleBook: "next-stage-book",
	stageToggleTheater: "next-stage-theater",
	stageToggleZen: "next-stage-zen",
	heavyCardToggleBtn: "next-heavy-card-toggle",
	companionToggleBtn: "next-companion-toggle",
	typographyBtn: "next-typography-btn",
	typographyPopover: "next-typography-popover",
	entityUnderlineToggle: "next-entity-underline-toggle",
	undoBtn: "next-undo-btn",
	workbenchToggleBtn: "next-workbench-toggle",

	// 正文流、楼层交互、实体速览、内联编楼与 REPLACE（U2 / U3 / U8 / U9 / U12 / X9）
	floorList: "next-floor-list",
	floorItemPrefix: "next-floor-",
	floorSwipeBadgePrefix: "next-floor-swipe-",
	floorLastActionLine: "next-floor-last-actions",
	floorRerollBtn: "next-floor-reroll-btn",
	floorAddCandidateBtn: "next-floor-add-candidate-btn",
	floorInlineEditor: "next-floor-inline-editor",
	floorInlineSaveBtn: "next-floor-inline-save",
	floorInlineCancelBtn: "next-floor-inline-cancel",
	floorTruncatedBadge: "next-floor-truncated-badge",
	replaceInlineBar: "next-replace-inline-bar",
	replaceDiffOld: "next-replace-diff-old",
	replaceDiffNew: "next-replace-diff-new",
	replaceChipPrefix: "next-replace-chip-",
	replaceAdoptBtn: "next-replace-adopt-btn",
	replaceRedoBtn: "next-replace-redo-btn",
	replaceCancelBtn: "next-replace-cancel-btn",
	entityQuickCard: "next-entity-quick-card",
	entityQuickCardClose: "next-entity-quick-card-close",
	mobileFloorSheet: "next-mobile-floor-sheet",
	versionDrawer: "next-version-drawer",

	// 流式输出与贴底控制（U9）
	streamingSection: "next-streaming-section",
	breathingPlaceholder: "next-breathing-placeholder",
	scrollLockPill: "next-scroll-lock-pill",

	// 推进方向（§一 / I9）
	pushDirectionsTail: "next-push-directions-tail",
	pushDirectionItemPrefix: "next-push-direction-",

	// 写作台（U4 / U10 / D4）
	composer: "next-composer",
	composerWorldBtn: "next-composer-world-btn",
	composerTextarea: "next-composer-textarea",
	composerSendBtn: "next-composer-send-btn",
	composerStopBtn: "next-composer-stop-btn",
	composerSteerBtn: "next-composer-steer-btn",
	composerModeSelect: "next-composer-mode-select",
	composerSendKindSelect: "next-composer-kind-select",
	composerContinueBtn: "next-composer-continue-btn",
	composerQueueChip: "next-composer-queue-chip",
	composerQueueCancelBtn: "next-composer-queue-cancel",
	composerVoiceBtn: "next-composer-voice-btn",
	composerAttachInput: "next-composer-attach-input",
	composerAttachList: "next-composer-attach-list",

	// 统一工作台（U5）
	workbench: "next-workbench",
	workbenchCloseBtn: "next-workbench-close",
	workbenchTabPrefix: "next-workbench-tab-",
	workbenchPanelPrefix: "next-workbench-panel-",
	workbenchLockNotice: "next-workbench-lock-notice",
	workbenchPanelStudioBtn: "next-workbench-panel-studio-btn",
	workbenchAudioStudioBtn: "next-workbench-audio-studio-btn",
	exportTemplateBtn: "next-export-template-btn",
	computeProfileSelect: "next-compute-profile-select",

	// 设置页与双轨外观
	settingsView: "next-settings-view",
	settingsGroupModels: "next-settings-models",
	settingsGroupAssets: "next-settings-assets",
	settingsGroupApp: "next-settings-app",
	settingsCustomCssInput: "next-settings-custom-css",
	settingsCustomCssSave: "next-settings-custom-css-save",
	settingsSafeCssBanner: "next-settings-safe-css-banner",
	settingsAvatarInput: "next-settings-avatar-input",
	settingsWallpaperInput: "next-settings-wallpaper-input",
	settingsFontInput: "next-settings-font-input",
	settingsAudioStudioToggle: "next-settings-audio-studio-toggle",
	exportLightBackupBtn: "next-export-light-backup-btn",
	exportDiagnosticsBtn: "next-export-diagnostics-btn",
} as const);

export type NextTestIdKey = keyof typeof NEXT_TESTIDS;
