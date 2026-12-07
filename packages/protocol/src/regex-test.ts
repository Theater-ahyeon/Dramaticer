/** `POST /api/stories/:id/regex/test` 作用范围。 */
export type StoryRegexTestScope = "display" | "prompt" | "thinking";

export interface StoryRegexTestRequest {
	readonly scope?: StoryRegexTestScope;
	readonly text: string;
}

export interface StoryRegexTestStepView {
	readonly id: string;
	readonly name: string;
	readonly pattern: string;
	readonly source: "card" | "preset" | "global";
	readonly applicable: boolean;
	readonly skipReason: string | null;
	readonly matched: boolean;
	readonly changed: boolean;
	readonly durationMs: number;
	readonly error: string | null;
	readonly outputPreview: string;
}

export interface StoryRegexTestResponse {
	readonly storyId: string;
	readonly scope: StoryRegexTestScope;
	readonly regexEnabled: boolean;
	readonly inputText: string;
	readonly finalText: string;
	readonly totalRules: number;
	readonly executedRules: number;
	readonly matchedRules: number;
	readonly errorRules: number;
	readonly totalDurationMs: number;
	readonly steps: readonly StoryRegexTestStepView[];
}
