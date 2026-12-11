/**
 * 可挂载的功能视图中立层入口（D1 / D2）：
 * - 允许依赖 `../lib`、`../api`、`@dramaticer/protocol`；
 * - 严禁依赖 `../shell` 或 `../v4`；
 * - `features/studios/**` 严禁使用 `useLoad` 或 `window.dispatchEvent`。
 */
export const FEATURES_LAYER_VERSION = 1 as const;
export * from "./audio-bgm/index";
export * from "./companion/index";
export * from "./compare/index";
export * from "./heavy-card/index";
export * from "./panel-studio/index";
export * from "./studios/index";
