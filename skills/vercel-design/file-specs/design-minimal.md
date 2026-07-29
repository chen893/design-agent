# Design project - canvas layout (vercel-design)

> Platform SSOT: [`docs/host-contract.md`](../../../docs/host-contract.md).  
> This file is a Skill-side quick reference; the Host Contract wins on conflict.

Create projects with `mcp__host__create_design_project`. Do not hand-write the skeleton.

```text
<project-name>/
|-- <project-name>.design
|-- colors_and_type.css      # optional
|-- assets/                  # includes vercel-brand.css
`-- pages/
    `-- {slug}.html
```

Project and page names use kebab-case. Page IDs use `page-{slug}`. Each page registers `devMetadata.htmlSrc: pages/{slug}.html` in the `.design` file.

Do not create `partials/`, `orchestration-summary.json`, or `generation-tree.json`. Validate with `mcp__host__validate_host_contract` before handoff.
