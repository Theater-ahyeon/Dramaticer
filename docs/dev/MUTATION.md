# 三个模块的代码级变异测试

运行：`node scripts/mutation-run.mjs`。运行器与变异定义分别位于 `scripts/mutation-run.mjs`、`scripts/mutation-suites.json`，不引入依赖。自测：`node --test scripts/mutation-run.test.mjs`。

每个变异使用唯一的精确 `old → new` 文本替换。每个模块先运行未变异的集成/契约测试作为基线；基线失败会停止。测试非零退出码记为 killed，零退出码记为 survived；超时和中断记为错误，不计入得分。

| 模块 | 变异体 | killed | survived | 得分 |
|---|---:|---:|---:|---:|
| 备份恢复流式 ZIP 与错误分类 | 8 | 7 | 1 | 87.5% |
| EJS include 注册表与未知选项 | 8 | 6 | 2 | 75% |
| 新存储层不可变性与并发语义 | 8 | 6 | 2 | 75% |
| 合计 | 24 | 19 | 5 | 79.17% |

## 补充的回归测试

- `packages/server/test/backup-restore-streaming.test.ts`：重复 ZIP 条目、伪造的超限解压声明、实际解压字节超过上限的压缩炸弹。压缩炸弹由合成零字节流生成，磁盘与内存均有界。
- `packages/st-compat/test/st-ejs-generation.test.ts`：省略选项时 `maxTokens` 保持 `undefined`。
- `packages/st-compat/test/st-ejs-include.test.ts`：注册表拒绝空白名称，未知读取直接报错，同名注册覆盖。

## 存活变异体

- `restore-empty-body-boundary`：`size` 由 `chunk.length` 累加，长度不可能为负；`size === 0` 与 `size <= 0` 等价。
- `include-data-guard`：EJS include 只读取 includer 返回的 `filename` 与 `template`，额外 `data` 字段不参与执行。
- `sandbox-depth-boundary`：`MAX_DEPTH` 的声明值为 64，改为字面量 64 后比较行为相同。
- `schema-dimension-boundary`：守卫先执行 `Number.isInteger`；整数域中 `< 1` 与 `<= 0` 接受同一组值。
- `cas-revision-comparison`：`setHead` 在同一连接的同步事务内先由 `#assertCas` 读取并比较修订号，随后执行 UPDATE；期间没有其他写入者可以插入。移除 SQL 中的重复比较不改变结果。

存储层的仓储通过组合既有槽位工作。玩家锁与修订号的权威实现位于 `packages/core/src/store/ports/nodes-port.ts` 和 `packages/core/src/store/repos/director-lines.ts`，变异定义明确记录这些路径；触发器与工作单元变异直接作用于 `packages/core/src/storage/`。

## 最终验证

- `node scripts/mutation-run.mjs`：19/24 killed，总计 79.17%；三个模块得分与上表一致。
- `node --test scripts/mutation-run.test.mjs`：3/3 通过。
- `pnpm exec vitest run packages/core/test/ packages/server/test/ packages/st-compat/test/ --project unit`：390 文件通过、8 文件跳过；2706 测试通过、15 跳过。
- `pnpm exec biome check packages/server/test/backup-restore-streaming.test.ts packages/st-compat/test/st-ejs-generation.test.ts packages/st-compat/test/st-ejs-include.test.ts`：通过。
- `pnpm run invariants`：通过。
- `pnpm run typecheck`：通过。
- `pnpm run commits`：通过。

## 还原保证

运行器仅改写干净且已被 Git 跟踪的文件，应用前比较工作区与 HEAD 的 SHA-256。每个变异在 `finally` 中执行 `git checkout -- <file>`，再比较还原字节与 HEAD，并检查文件状态；任何失败立即抛出并停止后续变异。SIGINT/SIGTERM 会终止子测试并进入同一还原路径。进程被强制终止时无法执行 `finally`，下次运行会因文件不干净而拒绝继续，不会把残留变异计为有效结果。
