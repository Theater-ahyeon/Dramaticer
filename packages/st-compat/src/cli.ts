import {
	backgroundJobPlugin,
	runActionsCli,
	runDirectorCli,
	runExplainCli,
	runLedgerCli,
	runOpeningCli,
	runProbeCli,
	runStatsCli,
	runWorkCli,
} from "@dramaticer/core";
import {
	ILLUSTRATE_JOB_KIND,
	IMAGE_ORGANIZER_JOB_KIND,
	VISUAL_PROFILE_JOB_KIND,
	createIllustrateHandler,
	createImageOrganizerHandler,
	createVisualProfileHandler,
	illustrateNeedsRun,
	imageOrganizerNeedsRun,
	loadImagesConfig,
	runImagesCli,
	visualProfileNeedsRun,
	visualStageStore,
} from "@dramaticer/visual-stage";
import { runChatCli } from "./chat/cli.js";

const USAGE =
	"用法：dramaticer <probe|chat|work|ledger|open|director|actions|explain|images|stats> ...";

async function main(args: readonly string[]): Promise<void> {
	const command = args[0];
	if (command === "probe") {
		await runProbeCli(args);
		return;
	}
	if (command === "chat") {
		await runChatCli(args);
		return;
	}
	if (command === "work") {
		await runWorkCli(args, {
			resolveExtraWorkExtension: async ({ imagesPath, mediaDir }) => {
				const imagesConfig = await loadImagesConfig(imagesPath);
				return {
					extraPlugins: [
						backgroundJobPlugin(
							"background.visual-profile",
							VISUAL_PROFILE_JOB_KIND,
							{
								handler: createVisualProfileHandler(),
								enqueue: "story",
								tier: "gap",
								needsRun: visualProfileNeedsRun,
							},
						),
						backgroundJobPlugin(
							"background.image-organizer",
							IMAGE_ORGANIZER_JOB_KIND,
							{
								handler: createImageOrganizerHandler(),
								enqueue: "story",
								tier: "gap",
								needsRun: imageOrganizerNeedsRun,
							},
						),
						backgroundJobPlugin("background.illustrate", ILLUSTRATE_JOB_KIND, {
							handler: createIllustrateHandler({
								config: imagesConfig,
								mediaDir,
							}),
							enqueue: "story",
							tier: "gap",
							needsRun: illustrateNeedsRun,
						}),
					],
					beforeDrain: (store) => {
						visualStageStore(store.extensionDb).requeueRunningNodeImages();
					},
				};
			},
		});
		return;
	}
	if (command === "ledger") {
		await runLedgerCli(args);
		return;
	}
	if (command === "open") {
		await runOpeningCli(args);
		return;
	}
	if (command === "director") {
		await runDirectorCli(args);
		return;
	}
	if (command === "actions") {
		runActionsCli(args);
		return;
	}
	if (command === "explain") {
		await runExplainCli(args);
		return;
	}
	if (command === "stats") {
		await runStatsCli(args);
		return;
	}
	if (command === "images") {
		await runImagesCli(args);
		return;
	}
	throw new Error(USAGE);
}

try {
	await main(process.argv.slice(2));
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
