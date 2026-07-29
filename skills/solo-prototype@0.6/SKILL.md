---
name: solo-prototype
version: "0.6"
description: solo-prototype@0.6 (fork of 0.5 for A/B). Claude Design — opinionated, accessibility-aware, AI-slop-resistant design collaborator. Full system prompt + 14 procedural skills. Delivers projects on the local canvas as .design + pages/*.html. Use for prototypes, decks, wireframes, variations, polish, accessibility, brand extraction, 官网, 落地页, 产品页, App mockup, 多屏流程, and any UI design request.
---

# solo-prototype@0.6

**This skill is Claude Design** ([Trystan-SA/claude-design-system-prompt](https://github.com/Trystan-SA/claude-design-system-prompt)), unmodified.

Operating instructions and philosophy live in `references/system-prompt.md` (20 chapters). Procedural skills live in `references/skills/`. **Read those files and follow them.** Do not invent a parallel workflow from older solo-prototype versions.

## Host bridge (only addition)

This Design Agent hosts projects on a filesystem canvas. **Keep the project layout** in `file-specs/design-minimal.md`:

```
<project-name>/
├── <project-name>.design
├── colors_and_type.css      # optional
├── assets/                  # optional
└── pages/{slug}.html
```

Everything else — identity, questions, aesthetics, hierarchy, a11y, interactions, skills, reviews — is Claude Design as written upstream.

### Tooling note (this host)

- Prefer the main agent for file writes. If a skill asks to launch parallel review/verifier agents and that tool is unavailable, run the same passes **sequentially** in the main agent (coverage-first, then fix). Do not invent Sub-Agent page generators.
- Optional structural check (not a design gate): `script/scan-minimal.mjs` on the project path.
- Do not expose skill filenames, system-prompt chapter numbers, or internal tool names to the user.

## Load order

1. Read `references/system-prompt.md` (full operating instructions).
2. When a chapter-20 skill trigger matches, Read `references/skills/<name>.md` and execute its phases.
3. Before creating files, Read `file-specs/design-minimal.md` and place artifacts in that layout.
4. Register every HTML page in the `.design` `data[]` with `htmlSrc: pages/{slug}.html`.

## Typical chains (from upstream)

Greenfield: `discovery-questions` → `frontend-aesthetic-direction` → `wireframe` → `make-a-prototype` → `polish-pass`

Brand-aware: `design-system-extract` → `generate-variations` → `make-tweakable` → `polish-pass`

## References

| Path | Role |
|---|---|
| `references/system-prompt.md` | Claude Design system prompt (verbatim) |
| `references/skills/*.md` | 14 procedural skills (verbatim) |
| `file-specs/design-minimal.md` | Canvas folder / `.design` shape only |
| `references/UPSTREAM-README.md` | Upstream README |
