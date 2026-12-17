import { useCallback, useRef } from "react";
import type { ComposerSendKind, ComposerStore } from "../lib/composer-store";
import { useToast } from "../lib/toast";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import {
	isStScriptOrSlashCommand,
	routeQuickReplyMessage,
} from "./quick-reply-router";

interface ComposerCommandOptions {
	readonly storyId: string;
	readonly composerStore: ComposerStore;
	readonly generating: boolean;
	readonly sendKind: ComposerSendKind;
	readonly oocNote: string;
	readonly attachments: readonly {
		readonly id: string;
		readonly name: string;
		readonly mimeType: string;
		readonly dataUrl: string;
	}[];
	readonly onSend: (payload: {
		readonly text: string;
		readonly sendKind: ComposerSendKind;
		readonly oocNote: string;
		readonly attachments: ComposerCommandOptions["attachments"];
	}) => void;
	readonly onQueue: (payload: {
		readonly attachments: ComposerCommandOptions["attachments"];
		readonly id: string;
		readonly text: string;
		readonly sendKind: ComposerSendKind;
		readonly oocNote: string;
	}) => void;
	readonly onPush?: (push: "advance" | "quick" | "jump") => void;
	readonly onOpenAssistant?: (prompt?: string) => void;
	readonly onCommandSent: () => void;
	readonly onDraftSent: () => void;
}

/** 写作台与快捷回复共用指令判定及沙箱路由，命令永远不会进入普通正文发送路径。 */
export function useComposerCommand(options: ComposerCommandOptions) {
	const toast = useToast();
	const sandboxHost = useStorySandboxHost();
	const pendingRef = useRef(false);
	const routeCommand = useCallback(
		async (rawText: string): Promise<boolean> => {
			const text = rawText.trim();
			if (!isStScriptOrSlashCommand(text)) return false;
			if (pendingRef.current) return true;
			pendingRef.current = true;
			try {
				const sandboxActive =
					sandboxHost.enabled &&
					(sandboxHost.storyId === null ||
						sandboxHost.storyId === options.storyId);
				const outcome = await routeQuickReplyMessage(text, {
					sendOrQueueText: (body) => {
						if (options.generating) {
							options.onQueue({
								attachments: options.attachments,
								id: `q-${Date.now()}`,
								text: body,
								sendKind: options.sendKind,
								oocNote: options.oocNote,
							});
						} else {
							options.onSend({
								text: body,
								sendKind: options.sendKind,
								oocNote: options.oocNote,
								attachments: options.attachments,
							});
							options.onCommandSent();
						}
					},
					insertDraft: (body) => {
						const current = options.composerStore.getSnapshot().text.trim();
						options.composerStore.setText(
							current ? `${current}\n${body}` : body,
						);
					},
					setDraftText: (body) => options.composerStore.setText(body),
					onPush: options.onPush,
					onOpenAssistant: options.onOpenAssistant,
					onToast: toast,
					onPopup: toast,
					triggerSandboxSlash: sandboxActive ? sandboxHost.triggerSlash : null,
				});
				const preservesDraft =
					(outcome.kind === "local" || outcome.kind === "native") &&
					(outcome.command === "/input" ||
						outcome.command === "/setinput" ||
						outcome.command === "/insert");
				if (
					!preservesDraft &&
					(outcome.kind === "local" ||
						outcome.kind === "native" ||
						(outcome.kind === "sandbox" && outcome.ok)) &&
					options.composerStore.getSnapshot().text.trim() === text
				) {
					options.composerStore.setText("");
				}
				return true;
			} finally {
				pendingRef.current = false;
			}
		},
		[
			options,
			sandboxHost.enabled,
			sandboxHost.storyId,
			sandboxHost.triggerSlash,
			toast,
		],
	);
	const submitText = useCallback(
		async (text: string) => {
			if (pendingRef.current || (await routeCommand(text))) return;
			if (options.generating) {
				options.onQueue({
					attachments: options.attachments,
					id: `q-${Date.now()}`,
					text,
					sendKind: options.sendKind,
					oocNote: options.oocNote,
				});
			} else {
				options.onSend({
					text,
					sendKind: options.sendKind,
					oocNote: options.oocNote,
					attachments: options.attachments,
				});
			}
			options.onDraftSent();
		},
		[options, routeCommand],
	);
	return { routeCommand, submitText };
}
