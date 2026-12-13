# Branch DAG, compare & node replay

Branch DAG, compare & node replay lets a user inspect the full immutable floor tree as an interactive zoomable/pannable SVG DAG (`next-branch-dag-drawer`), switch the active story head between branches, compare any two branches side-by-side (`BranchComparePanel`), and trigger `llm` (SSE with abort) or `deterministic` background replay from any historical node.

## Sub-features

- `dag-svg-drawer` lazily opens `next-branch-dag-drawer` with `next-branch-dag-svg`, pan/zoom/reset buttons (`next-branch-dag-{zoom-in,zoom-out,reset-view}-btn`), and clickable `next-branch-dag-node-<nodeId>` nodes.
- `dag-head-switch` moves the active story head to a selected branch tip via `next-branch-dag-switch-btn` (`POST /api/stories/<storyId>/head`).
- `dag-branch-compare` picks left/right branch nodes (`next-branch-dag-compare-{left,right}-btn`) and opens side-by-side prose + ledger diff comparison (`branch-compare-{panel,lca,diffs,side-left,side-right}` or `next-branch-compare-dialog`).
- `dag-node-replay` runs `deterministic` or `llm` background replay from the selected node (`next-branch-dag-replay-mode` + `next-branch-dag-replay-btn` → `POST /api/stories/<storyId>/background/replay`), displaying live status (`next-branch-dag-replay-status`) and abort control (`next-branch-dag-replay-abort-btn`).

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `支线 ▾` (`next-branch-dropdown-btn`) → `打开时空树 DAG` (`next-branch-dag-open-btn`).
- Or open `工作台` → `时空` (`next-workbench-tab-timeline`) and click `next-wb-timeline-{open-dag,compare,replay}-btn`.
- Or click `对比支线` (`next-floor-action-compare`) / `从此楼重新提取` (`next-floor-action-replay`) on the last floor action bar.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` containing at least 2 sibling nodes/branches (e.g., demo story after clicking `next-floor-add-candidate-btn`).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open interactive SVG DAG.** On `/stories/<storyId>/play`, click `next-branch-dropdown-btn`, wait for `next-branch-dropdown-menu`, click `next-branch-dag-open-btn`, and wait for `next-branch-dag-drawer` and `next-branch-dag-svg`.
- **Compare two branches & trigger deterministic replay.** Select two sibling nodes (`next-branch-dag-node-<idA>`, `next-branch-dag-compare-left-btn`, `next-branch-dag-node-<idB>`, `next-branch-dag-compare-right-btn`), click `next-branch-dag-open-compare-btn`, and wait for `branch-compare-side-left`. Select `deterministic` in `next-branch-dag-replay-mode`, click `next-branch-dag-replay-btn`, and wait for `next-branch-dag-replay-status`.
- **Proof.** Capture `branch-dag/dag.png`, verify `browser state` (`overflowPx: 0`), and press `Escape` to close the drawer.

## Gotchas

- `NextBranchDagDrawer` is `React.lazy`; always wait on `next-branch-dag-drawer` and `next-branch-dag-svg` before interacting with SVG nodes.
- Branch comparison requires at least 2 distinct nodes/branches; on a single-branch story, add a candidate or inline edit first.
- Active `llm` replay holds a staging lock that blocks concurrent turns and ledger state edits with HTTP `409` (`ReplayConflictError`); see `verify-replay-protocol` for protocol invariants.
