# `packages/web/src/features/`

可挂载的功能视图中立层（Unified Master Blueprint §二 D1 / D2）：

- 允许被 `shell/`（新壳）与 `v4/`（旧壳薄挂载）共同消费；
- 严禁从 `../shell/` 或 `../v4/` 导入（由 `scripts/check-invariants.mjs` D2 门禁强制检查）；
- `features/studios/**` 统一使用 `lib/resource-store.ts`，严禁使用 `useLoad` 或 `window.dispatchEvent`。
