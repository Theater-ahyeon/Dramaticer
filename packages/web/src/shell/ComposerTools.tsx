import type { TurnRequest } from "@dramaticer/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ComposerStore } from "../lib/composer-store";
import { useToast } from "../lib/toast";
import {
	type SpeechRecognitionLike,
	getSpeechRecognitionCtor,
} from "./impersonate-stream";
import { NEXT_TESTIDS } from "./testids";

export function ComposerTools({
	mobile,
	active,
	children,
}: {
	readonly mobile: boolean;
	readonly active: boolean;
	readonly children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (!active || !mobile || !open) return;
		const dismiss = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		const handleEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setOpen(false);
			trigger.current?.focus();
		};
		document.addEventListener("pointerdown", dismiss);
		document.addEventListener("keydown", handleEscape, true);
		return () => {
			document.removeEventListener("pointerdown", dismiss);
			document.removeEventListener("keydown", handleEscape, true);
		};
	}, [active, mobile, open]);
	if (!mobile) return <div className="next-composer-tools">{children}</div>;
	return (
		<div className="next-tool-picker" ref={root}>
			<button
				ref={trigger}
				type="button"
				className="next-btn"
				aria-expanded={open}
				aria-label="写作工具"
				onClick={() => setOpen(!open)}
			>
				工具 {open ? "▴" : "▾"}
			</button>
			<div className="next-tool-options" hidden={!open}>
				{children}
			</div>
		</div>
	);
}

type TurnPushKind = NonNullable<TurnRequest["push"]>;
const PUSH_OPTIONS: readonly (readonly [TurnPushKind, string])[] = [
	["advance", "单段"],
	["quick", "本场"],
	["jump", "跳转"],
];

export function ContinueMenu({
	generating,
	onPush,
}: {
	readonly generating: boolean;
	readonly onPush: (kind: TurnPushKind) => void;
}) {
	const [pushMenuOpen, setPushMenuOpen] = useState(false);
	const ref = useRef<HTMLButtonElement>(null);
	return (
		<div
			style={{ position: "relative" }}
			onBlur={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget)) setPushMenuOpen(false);
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					setPushMenuOpen(false);
					ref.current?.focus();
				}
			}}
		>
			<button
				type="button"
				className="next-btn"
				disabled={generating}
				data-testid={NEXT_TESTIDS.composerContinueBtn}
				ref={ref}
				aria-expanded={pushMenuOpen}
				onClick={() => setPushMenuOpen((prev) => !prev)}
			>
				继续生成 ▾
			</button>
			{pushMenuOpen ? (
				<div
					className="next-popover"
					style={{ bottom: "46px", position: "absolute" }}
				>
					<div className="next-stack">
						{PUSH_OPTIONS.map(([kind, label]) => (
							<button
								key={kind}
								type="button"
								className="next-btn next-btn-ghost"
								onClick={() => {
									setPushMenuOpen(false);
									onPush(kind);
								}}
							>
								{label}
							</button>
						))}
					</div>
				</div>
			) : null}
		</div>
	);
}

export function VoiceInput({
	composerStore,
	active,
}: { readonly composerStore: ComposerStore; readonly active: boolean }) {
	const [listening, setListening] = useState(false);
	const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
	const toast = useToast();
	useEffect(() => {
		if (!active) setListening(false);
		return () => {
			const rec = recognitionRef.current;
			if (!rec) return;
			recognitionRef.current = null;
			rec.onresult = rec.onend = rec.onerror = null;
			rec.stop();
		};
	}, [active]);
	const handleToggleVoice = () => {
		if (listening && recognitionRef.current !== null) {
			recognitionRef.current.stop();
			setListening(false);
			return;
		}
		const Ctor = getSpeechRecognitionCtor();
		if (Ctor === null) {
			toast("此浏览器不支持听写，请使用键盘输入");
			return;
		}
		const rec = new Ctor();
		rec.lang = "zh-CN";
		rec.interimResults = false;
		rec.maxAlternatives = 1;
		rec.onresult = (event) => {
			const transcript = event.results[0]?.[0]?.transcript?.trim() ?? "";
			if (transcript) {
				const current = composerStore.getSnapshot().text;
				composerStore.setText(
					current ? `${current} ${transcript}` : transcript,
				);
			}
		};
		rec.onerror = () => {
			setListening(false);
			toast("听写中断，请检查麦克风权限或直接输入文字");
		};
		rec.onend = () => setListening(false);
		recognitionRef.current = rec;
		setListening(true);
		try {
			rec.start();
		} catch {
			rec.onerror?.();
		}
	};

	return (
		<button
			type="button"
			className={listening ? "next-btn next-btn-primary" : "next-btn"}
			aria-pressed={listening}
			aria-label="语音输入"
			data-testid={NEXT_TESTIDS.composerVoiceBtn}
			onClick={handleToggleVoice}
		>
			{listening ? "停止听写" : "语音"}
		</button>
	);
}
