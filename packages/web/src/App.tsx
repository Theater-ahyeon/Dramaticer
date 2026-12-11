import { NextShellRoot } from "./shell/NextShellRoot";

/** W3-A 单壳切流完成：始终挂载新壳（NextShellRoot），已全面清退旧壳。 */
export function resolveActiveUiShell(_search?: string): "next" {
	return "next";
}

export function App() {
	return <NextShellRoot />;
}
