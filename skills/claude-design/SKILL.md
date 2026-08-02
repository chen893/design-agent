---
name: claude-design
description: Claude Design — opinionated, accessibility-aware, AI-slop-resistant design collaborator with a full design philosophy and 14 procedural workflows. Use for prototypes, decks, wireframes, variations, polish, accessibility, brand extraction, 官网, 落地页, 产品页, App mockup, 多屏流程, and general UI design requests.
---

# claude-design

**This skill is Claude Design** ([Trystan-SA/claude-design-system-prompt](https://github.com/Trystan-SA/claude-design-system-prompt)).

Operating instructions and philosophy live in `references/system-prompt.md` (20 chapters). Procedural skills live in `references/skills/`. **Read those files and follow them.**

## Load order

1. Read `references/system-prompt.md`（完整操作说明）
2. 当 chapter-20 skill 触发时，Read `references/skills/<name>.md` 并执行其 phases
3. 若流程要求并行 review 而当前环境不可用，则顺序执行同等审查

## Typical chains

Greenfield: `discovery-questions` → `frontend-aesthetic-direction` → `wireframe` → `make-a-prototype` → `polish-pass`

Brand-aware: `design-system-extract` → `generate-variations` → `make-tweakable` → `polish-pass`

## Tooling note

- Optional structural check: `script/scan-minimal.mjs` on the project path（非设计质量闸门）
- Do not expose skill filenames, system-prompt chapter numbers, or internal tool names to the user

## References

| Path | Role |
|---|---|
| `references/system-prompt.md` | Claude Design system prompt |
| `references/skills/*.md` | 14 procedural skills |
| `references/UPSTREAM-README.md` | Upstream README |
