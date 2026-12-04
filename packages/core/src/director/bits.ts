import { createHash } from "node:crypto";
import {
	DIRECTOR_BIT_CONDITION_KINDS,
	DIRECTOR_BIT_RECORD_NAME,
	type DirectorBit,
	type DirectorBitCondition,
	type DirectorBitConditionKind,
	type DirectorBitJudgment,
	type DirectorBitJudgments,
	type DirectorBitLedgerCondition,
	type DirectorBitTextCondition,
	type NewDirectorBitJudgmentsInput,
	type ReplaceDirectorBitsInput,
	assertDirectorBitJudgments,
	parseDirectorBitDefinitions,
	readSelectedDirectorBit,
} from "../domain/director-plan.js";

export {
	DIRECTOR_BIT_CONDITION_KINDS,
	DIRECTOR_BIT_RECORD_NAME,
	type DirectorBit,
	type DirectorBitCondition,
	type DirectorBitConditionKind,
	type DirectorBitJudgment,
	type DirectorBitJudgments,
	type DirectorBitLedgerCondition,
	type DirectorBitTextCondition,
	type NewDirectorBitJudgmentsInput,
	type ReplaceDirectorBitsInput,
	assertDirectorBitJudgments,
	parseDirectorBitDefinitions,
	readSelectedDirectorBit,
};

/** 自然语言条件的指纹：小品改动后旧判断不再复用。 */
export function directorBitTextFingerprint(
	bits: readonly DirectorBit[],
): string {
	const textBits = bits
		.filter(
			(bit): bit is DirectorBit & { condition: DirectorBitTextCondition } =>
				bit.condition?.kind === "text",
		)
		.map((bit) => ({ id: bit.id, text: bit.condition.text }));
	return createHash("sha256")
		.update(JSON.stringify(textBits))
		.digest("hex")
		.slice(0, 16);
}
