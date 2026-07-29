---
name: vercel-design
description: Design and build official Vercel-authored report and decision websites using Vercel's published brand guidelines, Geist typography, monochrome light/dark themes, evidence-led data storytelling, calculators, comparisons, responsive layouts, and accessible interaction. Use for Vercel-style reports, proposals, briefs, benchmarks, ROI or pricing calculators, performance analysis, and bespoke decision pages delivered on the local Design Agent canvas.
---

# Vercel Design

Create precise, restrained, evidence-led Vercel-authored pages. Treat the official reference as the design authority and the Host Contract as the delivery authority.

## Host Contract

Follow the platform **Host Contract** (`docs/host-contract.md`):

1. Create new projects with `mcp__host__create_design_project`.
2. Deliver `{name}/{name}.design` plus `pages/{slug}.html`; see `file-specs/design-minimal.md`.
3. Write page content directly with Write/Edit and validate with `mcp__host__validate_host_contract` before handoff.
4. Do not create `partials/`, `orchestration-summary.json`, or `generation-tree.json`.
5. Keep all page generation in the main Agent; do not dispatch page generators.

The Host Contract overrides source instructions about framework choice, routes, or output shape. The Vercel reference controls information architecture, typography, composition, visual language, responsive behavior, and interaction quality.

## Load Order

1. Read `references/vercel-brand-guidelines.md` completely before designing.
2. Inspect the user's supplied facts, formulas, units, sources, constraints, and existing brand assets.
3. Create the project skeleton with the Host tool.
4. Copy `assets/vercel-brand.css` into the generated project's `assets/vercel-brand.css` unchanged.
5. Link it from every page as `../assets/vercel-brand.css`; never use CSS `@import`.
6. Build the page-specific composition using the published `vbg-*` API and a custom namespace for page-owned selectors.
7. Validate the Host Contract and inspect desktop, mobile, light, and dark rendering.

## Theme Rules

The two supplied sources, `https://vercel.com/design.md` and `https://vercel.com/design.dark.md`, currently return byte-identical guidance. The bundled CSS already supports both themes.

- Default to automatic system theme with `<body class="vbg-report" data-theme="auto">`.
- Use `data-theme="light"` or `data-theme="dark"` only when the user explicitly requests a fixed theme.
- Do not add a visible theme switcher unless the user explicitly asks for one.
- Maintain equivalent hierarchy, legibility, contrast, and data meaning in both themes.

## Build Rules

- Lead with the reader's decision or strongest supported evidence, not a decorative hero.
- Preserve supplied facts and uncertainty; never invent metrics, recommendations, ownership, urgency, or proof.
- Use Geist Sans for interface and prose; reserve Geist Mono for code, paths, timestamps, and compact technical identifiers.
- Keep the visual system monochrome unless color conveys sourced state or distinguishes data.
- Use shared grid alignment, semantic HTML, visible focus, sufficient contrast, and responsive reflow.
- Use tables for exact lookup and charts only when they make a relationship faster to understand.
- Avoid generic SaaS cards, gradients, glass effects, decorative icons, stock imagery, and template repetition.
- Use the official wordmark and triangle treatments defined by the bundled CSS and reference.

## Completion

Confirm that:

1. The first viewport communicates the central question and strongest supported answer or evidence.
2. Executive and audit reading paths both work.
3. Page-specific CSS does not override published `vbg-*` primitives.
4. Desktop and narrow layouts do not overflow or shrink text into illegibility.
5. Light and dark themes preserve equivalent hierarchy and contrast.
6. `mcp__host__validate_host_contract` reports no errors.

