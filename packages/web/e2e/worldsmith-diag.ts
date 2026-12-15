import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request, Response } from "@playwright/test";

/**
 * 失败现场采集器：只读页面与网络状态，不改变用例行为。
 * 输出目录由 `PLAYWRIGHT_DIAG_DIR` 指定，缺省时不落盘（避免仓库里出现绝对路径）。
 */
export function createWorldsmithDiagProbe(page: Page): {
	readonly dump: (testName: string) => Promise<string | null>;
} {
	const pending = new Map<Request, number>();
	const consoleLines: string[] = [];
	const sseResponses: { url: string; status: number }[] = [];
	page.on("request", (request) => {
		pending.set(request, Date.now());
	});
	const settle = (request: Request) => {
		pending.delete(request);
	};
	page.on("requestfinished", settle);
	page.on("requestfailed", settle);
	page.on("console", (message) => {
		consoleLines.push(`[${message.type()}] ${message.text()}`);
		if (consoleLines.length > 200) consoleLines.shift();
	});
	page.on("response", (response: Response) => {
		const type = response.headers()["content-type"] ?? "";
		if (type.includes("text/event-stream")) {
			sseResponses.push({ url: response.url(), status: response.status() });
			if (sseResponses.length > 50) sseResponses.shift();
		}
	});

	const dump = async (testName: string): Promise<string | null> => {
		const dir = process.env.PLAYWRIGHT_DIAG_DIR;
		if (dir === undefined || dir.length === 0) return null;
		mkdirSync(dir, { recursive: true });
		const snapshot = await page.evaluate(() => {
			const items = Array.from(
				document.querySelectorAll('[data-testid^="next-worldsmith-"]'),
			).map((element) => {
				const html = element as HTMLElement;
				const style = window.getComputedStyle(html);
				const rect = html.getBoundingClientRect();
				return {
					testid: html.getAttribute("data-testid"),
					tag: html.tagName.toLowerCase(),
					disabled:
						html instanceof HTMLButtonElement ||
						html instanceof HTMLTextAreaElement ||
						html instanceof HTMLInputElement
							? html.disabled
							: null,
					value:
						html instanceof HTMLTextAreaElement ||
						html instanceof HTMLInputElement
							? html.value
							: null,
					visible:
						style.display !== "none" &&
						style.visibility !== "hidden" &&
						rect.width > 0 &&
						rect.height > 0,
					text: (html.textContent ?? "").slice(0, 120),
				};
			});
			const textarea = document.querySelector("textarea");
			return {
				url: window.location.href,
				textareaValue: textarea?.value ?? null,
				textareaDisabled: textarea?.disabled ?? null,
				worldsmithElements: items,
			};
		});
		const pendingList = Array.from(pending.entries()).map(([request, at]) => ({
			url: request.url(),
			method: request.method(),
			pendingMs: Date.now() - at,
		}));
		const payload = {
			testName,
			capturedAt: new Date().toISOString(),
			...snapshot,
			pendingRequests: pendingList,
			sseResponses,
			consoleTail: consoleLines.slice(-20),
		};
		const file = join(
			dir,
			`${testName.replace(/[^\w.-]+/g, "_")}-${Date.now()}.json`,
		);
		writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
		return file;
	};

	return { dump };
}
