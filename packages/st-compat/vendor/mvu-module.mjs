// 只在加载此模块的原卡沙箱内生效。校验结果是读取视图或待提交草稿。
export const Mvu = window.Mvu;
export default Mvu;

export function registerMvuSchema(schemaOrFactory) {
	let parsing = false;
	let reported = false;
	window.__stParseMvu = (data) => {
		if (parsing) return data;
		parsing = true;
		try {
			const schema =
				typeof schemaOrFactory === "function"
					? schemaOrFactory()
					: schemaOrFactory;
			const loose =
				typeof schema?.loose === "function" ? schema.loose() : schema;
			const result = loose.safeParse(data);
			if (
				result.success &&
				result.data &&
				typeof result.data === "object" &&
				!Array.isArray(result.data)
			) {
				reported = false;
				return result.data;
			}
		} catch {
			// 第三方校验器的异常可能带有完整变量值，仅上报分类。
		} finally {
			parsing = false;
		}
		if (!reported) {
			reported = true;
			window.__stReportRuntimeError?.(
				"原卡变量",
				new Error("变量未通过原卡校验，已保留原值"),
			);
		}
		return null;
	};
}

window.registerMvuSchema = registerMvuSchema;
if (Mvu) Mvu.registerMvuSchema = registerMvuSchema;
