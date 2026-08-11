# 领域文档入口

本仓库使用单一产品上下文。编码 Agent 的仓库级指令以根目录 `AGENTS.md` 为唯一入口；修改领域边界前，只阅读其中列出的、与当前任务直接相关的合同文档。

领域文档描述预期合同，当前源码、schema、工程配置和验证结果描述实现事实。两者冲突时应记录并解决冲突，不能继续复制旧文档结论。

If a root `CONTEXT.md` or `docs/adr/` is added later, read the entries relevant to the area being changed. Use their glossary terms in hypotheses, test names, issues, and implementation notes. Surface any conflict with an ADR explicitly instead of silently overriding it.

The producer workflow may create `CONTEXT.md` and ADRs lazily when new terminology or architectural decisions are resolved. Their current absence does not block diagnosis.
