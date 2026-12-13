/**
 * 兼容再导出：权威 `NEXT_TESTIDS` 已下沉至中性层 `packages/web/src/lib/testids.ts`，
 * 使 `features/` 与 `shell/` 在严守 D2（`features|lib ↛ shell`）边界下共享同一交互地标源。
 */
export { NEXT_TESTIDS, type NextTestIdKey } from "../lib/testids";
