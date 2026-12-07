# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-07（**Wave 6–11 全栈演进、重度卡真点击收官与架构降熵封版**）：
  - **重度酒馆卡兼容与全链路真机修复（Wave 6–7）**：补齐 `jquery-shim.js` 属性构造/父窗归一/`.toArray()`/`toastr` 动画回调、间接 `ident.top`/`ident.parent` 与 Lodash 父窗代理重定向、`Mvu.events`/`loadWorldInfo`/`POPUP_TYPE`/双参 `replaceScriptButtons`/`#chat` 显影与 `img-src`/`media-src`/`worker-src blob:`（严守 G10/I18）；独立建立 `llm_usage_events` 主账本修复用量全零统计；补齐混合思考模型 `enable_thinking: false` 透传与拒收回退、原著同块别名校验/宽松裁剪、创世工坊与助手顶栏交互及 BP1–BP3 断点可视化；修复 `.dramaticer.zip` Trace 重映射 500、`opening_packs`/`opening_candidates` 分叉与导出 500（`8d5c8bc0`）、停用世界书保留、ST `.jsonl` OOC 往返保真与书架单次聚合列表/置顶标签/批量导入。
  - **原生体验跃迁（Wave 8 & Wave 10–11）**：
    - 记忆与原著：记忆出处 `?floor=` 直跳、零依赖 SVG 关系图谱、秘密获知途径标签（零 LLM 开销）；原著别名感知整段检索、一键摘录文风示范、划选正文直接配图与舞台快捷换装；0-LLM 正则实时测试器、首行缩进排版与二级页 390px 适配。
    - 跨端与双向生态：Windows 托盘关闭偏好、Android 系统分享接卡（`ACTION_SEND`/`ACTION_VIEW`）、老存档 `.jsonl` 一键补建记忆与百科（守 I11）；跨故事 `Ctrl+K` FTS5 全局检索与「同世界开新局」；双向 ST `.png`/`.charx` 角色卡导出（故事与创世未定稿草案）；随行朗读迷你控制条 + 整楼自动连播，以及预设库可视化参数微调与双预设字级对比。
    - 性能、安全与降熵（Wave 9 & 10A/10C）：Migration v100 复合索引、消除 `GET /floors` N+1 SQL 与无重放 O(1) 短路、高风险操作自动本地安全点（滚动 3 份）与回滚；`packages/core/src` 类型逃逸全清零（`escapes: {}`），新增 `server`/`web`/`st-compat` 600 行 G3 与裸 `createObjectURL` AST 门禁；内聚拆解 `routes-sandbox.ts`、`apps/desktop/src/main.rs`、`shim.ts`、`floor-sandbox.ts` 与 `PlayFloorList.tsx`（2,932 → 1,400 行）；CSS 单包瘦身至 ~31.0 / 40 KB gzip。
  - **实测与门禁**：4 张真实重度卡真 Playwright `locator.click()` 全通（`postGrant=0 / duringClick=0 / rangeErrorFrames=[]`）、10 轮真实模型写作（0 栈溢出、字级对比/0-LLM 划选微编辑/存档点/分叉与故事包导出 201/200/用量统计 `totalCalls=29`）全通；同步修复 7 组共 24 条双端 E2E 回归（48/48 复跑全绿）并完成 Wave 11 合流封版。

## 下一步
- 清理 `tts-preset-wave11` worktree，在 `main` 最终提交上执行封版全量门禁、铁律真机实测与四端打包发布。

## 眼下要注意
- 根目录未跟踪 `*_AUDIT.md`、`AGENTS.md` 本地修改与 `dist-release/` 保持不入库；私有目录与个人数据严禁进入仓库、日志或测试夹具（I2）。
