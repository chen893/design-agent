# Domain Docs

This repository uses a single product context. `CLAUDE.md` is the current domain and runtime-contract entry point; read the architecture documents it links before changing a boundary.

If a root `CONTEXT.md` or `docs/adr/` is added later, read the entries relevant to the area being changed. Use their glossary terms in hypotheses, test names, issues, and implementation notes. Surface any conflict with an ADR explicitly instead of silently overriding it.

The producer workflow may create `CONTEXT.md` and ADRs lazily when new terminology or architectural decisions are resolved. Their current absence does not block diagnosis.
