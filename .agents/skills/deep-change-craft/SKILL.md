---
name: deep-change-craft
description: Judgment-only engineering craft for Dramaticer when making non-trivial bug fixes, API/module refactors, or narrative feature changes. Covers the four decisions compilers, linters, and check-invariants.mjs cannot enforce: root-cause sibling-pattern sweeps, deep-module state/seam ownership (Deletion Test), high-signal red-phase & failure-mode testing, and un-automatable narrative/product invariants (I6, I7, I9, I11, I13, Paper & Ink).
---

# Deep Change Craft (Judgment-Only Skill)

> Scope rule: Never restate checks already enforced by `tsc`, Biome, or `scripts/check-invariants.mjs` (`I1–I4`, `I10`, `I12`, `I15`, `I18`, `G1–G10`, `AGY`). Read this skill ONLY for engineering and product judgments that require human/agent reasoning.

## 1. Root-Cause & Sibling-Pattern Audit (Fix the Pattern, Not the Instance)

Before editing code to fix a defect or add an API:
1. **Verify trigger-state legitimacy**: Ask whether the state that caused the bug is legitimate. If it should never exist (e.g., stale cross-floor draft, unsanitized `[initvar]` key, `system` role entering a `userInput` regex loop), eliminate the producer or make the invalid state unrepresentable — do not add a guard/retry/fallback at the symptom site.
2. **Mandatory sibling-site sweep**: Search the repository for every semantically identical consumer, producer, or peer pipeline before writing the fix:
   - Fixing a `card-sandbox.ts` prompt regex loop? Audit `spreset.ts` and all other `TransportRewriter` / `ST_REGEX_PLACEMENT` callers.
   - Fixing `onAfterAssistantTurn` state validation? Audit `seedMvuInitVarsForStory`, `mergeMissingMvuDefaults`, and nested `diff.value` objects/arrays.
   - Fixing a UI interaction or store mutation? Audit both desktop and mobile sheets, keyboard shortcuts, and virtualized/non-virtualized paths.
3. **Converge to one SSOT**: When two or more call sites share the same rule, extract a single canonical helper/type (with compile-time `never` exhaustiveness where applicable) and migrate every sibling in the same change.

## 2. Deep-Module Seam & State-Ownership Design (Deletion Test)

Apply these rules whenever designing an API, splitting a file, or placing React/domain state:
1. **Apply the Deletion Test**: Ask *"If this layer/wrapper were deleted, would complexity vanish or spill into callers?"* Keep only deep modules that encapsulate real complexity behind a narrow, typed contract; delete pass-through adapters.
2. **Put state where its lifecycle lives**:
   - In `React.memo`-isolated lists (`NextFloorList`, virtual windows), isolate per-item edit/form state inside a keyed sub-component (`key={node.id}`) so keystrokes never re-render sibling floors and switching items cannot leak stale drafts.
   - In domain logic, separate pure validation/transformation functions (zero SQLite/IO) from stateful repositories so both unit/property tests and runtime code share the exact same contract.
3. **Never split for line-count cosmetics**: When approaching the 600-line G3 ceiling, extract a cohesive concept with its own name and invariant (e.g. `InlineFloorEditor.tsx`, `mvu-path-guard.ts`), never `foo-part2.ts` / `helpers.ts` / `misc.ts`.

## 3. High-Signal Red-Phase & Failure-Mode Testing

1. **Prove red before green**: For every bug fix or machine gate, run the new regression/mutation test against the unfixed code (or synthetic broken fixture) first and verify it fails on the exact target defect.
2. **Test behavior at public ports**: Prefer `StoryPluginAssembler` + `runChatTurn` / `compileTurnContext` / `commitGuardedLedgerWrites` and canonical `packages/web/test/helpers/mini-dom.ts` (`renderMiniDom`, strict `firePropEvent`) over hand-rolled `as unknown as` mocks or optional-chaining `handler?.()`.
3. **Eliminate false-green assertions**:
   - Never use loose `toBeGreaterThanOrEqual(n)` on rejection/error counts when exact equality proves zero duplicate/zombie emissions.
   - For multi-turn state pipelines (`[initvar]`, background jobs, replay), always run a quiet follow-up turn and assert idempotence (zero extra diffs/rejections).
   - For parsers, RFC 6901 pointers, regexes, and diff folding, include boundary tables (empty, whitespace, escaped `~0`/`~1`/`~01`, legitimate substrings vs traversal, nested objects/arrays).

## 4. Un-Automatable Narrative & Product Invariants (`审查` Checklist)

Before finalizing any change touching writing flow, background jobs, director, prompts, or UI surfaces, judge all five non-automatable invariants explicitly:

| Invariant | Judgment Question | Reject If... |
|---|---|---|
| **I6** | Are writing modes (`快速 / 规划 / 深度`) strictly player-switched? | Code silently upgrades/downgrades writing mode or runs extraction/settlement inline in the turn stream. |
| **I7** | Are stages fixed-order, bounded, traceable, and non-blocking? | Agents ping-pong dynamically, lack a hard cap / Trace record, or block prose display on background checks. |
| **I9** | Does the director suggest rather than command? | Prompts issue rigid script commands or punish the model for declining a suggested beat. |
| **I11** | Does gap work stay out of turns and inside budget? | Non-essential LLM work creeps into the synchronous turn path or ignores `RuntimeComputeProfile` budgets. |
| **I13** | Is model agency preserved? | Fast mode forces tool calls or rigid output tags; direct prose output in Plan/Deep mode is rejected instead of accepted as a floor. |
| **Paper & Ink UX** | Does the change keep L0 reading calm (progressive disclosure)? | New controls clutter the main reading stage instead of belonging in L1 Topbar/Workbench or L2 Studios/Inspector, or copy leaks internal architecture jargon outside `GLOSSARY.md`. |
