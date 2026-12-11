import {
	STAGE_EMOTION_LABELS,
	type StageCanonicalEmotion,
} from "@dramaticer/protocol";
import type { ReactNode } from "react";

/** 角色外观渲染器类型：内置立绘 / 占位徽章，以及面向未来 Live2D / VRM 的自定义扩展位。 */
export type AvatarRendererKind = "sprite" | "placeholder" | "custom";

export type CompanionCastSlot =
	| "left"
	| "center-left"
	| "center-right"
	| "right";

export interface AvatarPoseState {
	readonly characterId: string;
	readonly name: string;
	readonly expression?: StageCanonicalEmotion | string;
	readonly pose?: string;
	readonly spriteUrl?: string | null;
	readonly isSpeaking?: boolean;
	readonly slot?: CompanionCastSlot;
}

export interface AvatarRenderDescriptor {
	readonly kind: AvatarRendererKind;
	readonly src: string | null;
	readonly alt: string;
	readonly monogram: string;
	readonly expressionLabel: string;
	readonly pose: string;
	readonly customProps?: Readonly<Record<string, unknown>>;
}

/**
 * 可扩展角色渲染协议：
 * - `sprite`：常规立绘/表情图（默认）
 * - `placeholder`：无素材时的纸墨徽章占位
 * - `custom`：面向 Live2D / VRM 等未来三维/骨骼渲染器的稳定适配边界
 */
export interface AvatarRenderer {
	readonly id: string;
	readonly kind: AvatarRendererKind;
	readonly label: string;
	canRender(avatar: AvatarPoseState): boolean;
	resolve(avatar: AvatarPoseState): AvatarRenderDescriptor;
	renderCustom?(
		avatar: AvatarPoseState,
		descriptor: AvatarRenderDescriptor,
	): ReactNode;
	dispose?(): void;
}

const SAFE_IMAGE_URL_RE = /^(?:https?:\/\/|\/|\.\/|\.\.\/|data:image\/)/i;

export function isSafeVisualAssetUrl(url: string | null | undefined): boolean {
	if (typeof url !== "string") return false;
	const trimmed = url.trim();
	if (trimmed.length === 0) return false;
	if (/^data:image\/svg\+xml/i.test(trimmed)) return false;
	return SAFE_IMAGE_URL_RE.test(trimmed);
}

export function resolveExpressionLabel(expression?: string): string {
	if (expression === undefined || expression.trim().length === 0) {
		return STAGE_EMOTION_LABELS.neutral;
	}
	const key = expression.trim().toLowerCase() as StageCanonicalEmotion;
	return STAGE_EMOTION_LABELS[key] ?? expression.trim();
}

function getMonogram(name: string): string {
	const trimmed = name.trim();
	if (trimmed.length === 0) return "角";
	return Array.from(trimmed)[0] ?? "角";
}

export function createSpriteAvatarRenderer(): AvatarRenderer {
	return {
		id: "builtin-sprite",
		kind: "sprite",
		label: "立绘渲染器",
		canRender(avatar) {
			return isSafeVisualAssetUrl(avatar.spriteUrl);
		},
		resolve(avatar) {
			const expressionLabel = resolveExpressionLabel(avatar.expression);
			return {
				kind: "sprite",
				src: avatar.spriteUrl?.trim() ?? null,
				alt: `${avatar.name}（${expressionLabel}）`,
				monogram: getMonogram(avatar.name),
				expressionLabel,
				pose: avatar.pose ?? "default",
			};
		},
	};
}

export function createPlaceholderAvatarRenderer(): AvatarRenderer {
	return {
		id: "builtin-placeholder",
		kind: "placeholder",
		label: "纸墨占位渲染器",
		canRender() {
			return true;
		},
		resolve(avatar) {
			const expressionLabel = resolveExpressionLabel(avatar.expression);
			return {
				kind: "placeholder",
				src: null,
				alt: `${avatar.name}（${expressionLabel}）`,
				monogram: getMonogram(avatar.name),
				expressionLabel,
				pose: avatar.pose ?? "default",
			};
		},
	};
}

export const DEFAULT_AVATAR_RENDERERS: readonly AvatarRenderer[] = [
	createSpriteAvatarRenderer(),
	createPlaceholderAvatarRenderer(),
];

export function resolveAvatarRender(
	avatar: AvatarPoseState,
	renderers: readonly AvatarRenderer[] = DEFAULT_AVATAR_RENDERERS,
): {
	readonly renderer: AvatarRenderer;
	readonly descriptor: AvatarRenderDescriptor;
} {
	for (const renderer of renderers) {
		if (renderer.canRender(avatar)) {
			return { renderer, descriptor: renderer.resolve(avatar) };
		}
	}
	const fallback = createPlaceholderAvatarRenderer();
	return { renderer: fallback, descriptor: fallback.resolve(avatar) };
}

/** 根据在场人数（1–4）返回对称的舞台站位槽。 */
export function resolveCastSlotLayout(
	count: number,
): readonly CompanionCastSlot[] {
	if (count <= 1) return ["center-left"];
	if (count === 2) return ["left", "right"];
	if (count === 3) return ["left", "center-left", "right"];
	return ["left", "center-left", "center-right", "right"];
}
