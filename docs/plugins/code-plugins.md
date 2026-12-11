# 插件安装记录

Dramaticer 的第三方扩展统一使用声明式插件、卡片前端沙箱与 MCP 客户端。Node Worker 代码插件已经移除。

## 声明式插件

声明式插件使用 `dramaticer.plugin` 格式，完整字段见 [`declarative-plugins.md`](declarative-plugins.md)。插件可以描述台账字段、剧情小节、原生模板、块渲染器、楼层渲染器、技能、导演配置、事件池与舞台面板，不包含 Node 可执行代码。

卡片的 `requires` 与 `recommends` 继续用于核对声明式插件依赖。旧卡片里的 `playpacks` 字段仍可读取，依赖核对会忽略该字段。

## 卡片前端沙箱

需要自定义 HTML、CSS 或浏览器脚本的楼层渲染器运行在隔离沙箱 iframe 中。沙箱禁止 `allow-same-origin`，交互桥能力必须声明，高危能力由玩家显式授权，未声明的调用直接拒绝并记录 Trace（I18）。

## MCP 客户端

MCP 用于接入社区外部工具。工具发现、权限清单、回合内调用与超时预算由客户端统一管理；未声明权限的工具不能执行。

## 安装记录存储

SQLite `plugin_installations` 表继续保存插件名称、版本、清单 JSON、授权数据、安装来源与安装时间。`PluginInstallationRecord` 是中性存储类型，不解释清单内部的代码插件字段。故事包导出与导入继续保存、恢复该表的原始行。
