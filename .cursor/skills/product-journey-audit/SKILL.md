---
name: product-journey-audit
description: >-
  End-to-end product journey audit for Design Agent: open the running app in a
  real browser, walk primary user flows, and record UX bugs and optimization
  opportunities. Use whenever the user asks to audit UX, walk the full product
  flow, find experience issues, do a journey review, exploratory product QA,
  「体验走查」「全流程走查」「产品体验审计」「记一下体验问题」, or wants a
  structured list of product frictions after recent UI/session changes.
---

# Product Journey Audit (Design Agent)

Run a **real browser** walkthrough of Design Agent and produce a dated findings report. Prefer Chrome DevTools MCP (`user-chrome-devtools`). Do **not** rely on code-only review for product logic issues (session lifecycle, empty states, confirm dialogs, chips, etc.).

## Prerequisites

1. Dev stack running: `pnpm dev` → web **http://localhost:5180**, API **http://localhost:5181**.
2. If the server is down, start it (or ask the user) before auditing.
3. Prefer a clean or known session list; note existing data so findings are not confused with leftover empty sessions.

## Tools

| Step | Tool |
|------|------|
| Open / navigate | `list_pages`, `navigate_page`, `new_page` |
| Understand UI | `take_snapshot` (primary), `take_screenshot` when visual |
| Act | `click`, `fill`, `type_text`, `press_key`, `fill_form` |
| Observe side effects | `list_console_messages`, `list_network_requests` on failures |
| Resize | `resize_page` for mobile spot-check (375×812) |

Always `take_snapshot` before clicking so element `uid`s are current.

## Severity

| Level | Meaning |
|-------|---------|
| P0 | Blocks core task or loses data |
| P1 | Wrong product behavior / major friction (e.g. empty sessions on New) |
| P2 | Confusing UX, weak feedback, polish |
| P3 | Nice-to-have / polish |

Tag each finding: `bug` | `ux` | `a11y` | `perf` | `copy`.

## Journey checklist (must cover)

Execute in order when possible. Mark each step `pass` / `fail` / `blocked` / `skipped` with a one-line note.

### J1 — Cold start & empty state

- [ ] Load `/` with no (or few) sessions
- [ ] Empty state copy and primary CTA readable
- [ ] CTA opens a **draft** workspace (composer usable) **without** adding a sidebar row

### J2 — Lazy session creation

- [ ] Click **新建任务** once → no new list item
- [ ] Click **新建任务** again → still no extra list items; stay in draft
- [ ] Send first message → **exactly one** new list item appears; title/status sensible
- [ ] URL / hash updates to the new session id after create-on-send

### J3 — Session list & switch

- [ ] Select another session → messages/canvas restore; no cross-session bleed
- [ ] Running badge matches server truth (no zombie「执行中」)
- [ ] Search filters sessions; empty search results clear
- [ ] Delete with confirm → removed from list; if current, leave coherent empty/draft state

### J4 — Composer & send

- [ ] Welcome prompts send when clicked
- [ ] Textarea / contenteditable send (Enter vs button) matches expectations
- [ ] Sending disables double-submit; stop control appears while running
- [ ] Error toast on network/API failure (if injectable / already failing)

### J5 — New while running

- [ ] With a running session, **新建任务** → in-app confirm (not `window.confirm`)
- [ ] Cancel keeps current session running
- [ ] Confirm stops agent then opens **draft** (no eager empty list row)
- [ ] After confirm, main pane stays **blank** (no old messages reappearing from getMessages race)

### J-status — Occupancy & outcomes

- [ ] Stop → banner「已停止」/ info toast；**no** red error toast / no「Agent 执行完成」
- [ ] Stop does **not** show sidebar red failure badge (`user_stop` ≠ error)
- [ ] Kill/restart server with a previously-running session → list shows healed idle /「上次异常中断」, not fake busy forever
- [ ] SSE disconnect → mild copy that backend may still run; status resync via GET
- [ ] Delete control reachable on touch (visible without hover on narrow)

### J6 — Skills & settings shells

- [ ] Open **技能市场** → panel usable; close returns to chat
- [ ] Open **设置** → panel usable; theme toggle works
- [ ] No layout jump that hides composer permanently

### J7 — Canvas &「添加到对话」(when canvas has a page)

- [ ] Right panel opens when pages exist / toggle works
- [ ] **添加到对话** inserts an **inline chip** in the composer (not only a chip row above)
- [ ] Chip serializes into send payload (path/title visible in markup or bubble)
- [ ] Chip removable / editable without breaking the editor

### J8 — AskUserQuestion dock (when agent asks)

- [ ] Questions dock **above composer**, not lost in scroll
- [ ] Custom /「其他」free text works
- [ ] Submit shows pending state; answers reach the agent (no「user did not answer」)
- [ ] If no live AskUserQuestion: mark `blocked` and note how to trigger

### J9 — Task progress affordance

- [ ] Task list control lives in **workspace header** (not only in message stream)
- [ ] Survives scroll; opens/closes sensibly

### J10 — Mobile / narrow

- [ ] `resize_page` to ~375×812
- [ ] Sidebar drawer open/close
- [ ] Composer and header still usable; no critical overlap

### J11 — Demo mode (optional)

- [ ] `#demo` or product demo entry: banner visible; send/new blocked with clear toast

## Code-assisted hints (after browser fails)

If a step fails, briefly locate likely code (do not expand into a full refactor unless asked):

- Session draft / create-on-send → `packages/web/src/app/useSessionWorkspace.ts`
- Shell layout → `packages/web/src/app/App.tsx`, `Sidebar.tsx`
- Composer chips → `packages/web/src/features/chat/ComposerEditor.tsx`
- Questions dock → Questions panel under `features/chat`
- Canvas attach → `packages/web/src/features/canvas/PreviewCanvas.tsx`

## Output

1. Write a report to:

`docs/ux-audits/YYYY-MM-DD-journey.md`

(create `docs/ux-audits/` if missing). Use today's date in the user timezone.

2. Report structure:

```markdown
# Product journey audit — YYYY-MM-DD

## Summary
- Environment: web URL, git branch/HEAD short if available
- Scope: which journeys run
- Counts: P0/P1/P2/P3

## Journey results
| ID | Result | Note |
|----|--------|------|
| J1 | pass/fail/... | … |

## Findings
### P1 — short title
- **Type:** bug|ux|…
- **Repro:** steps
- **Expected / Actual:**
- **Likely area:** path or component
- **Screenshot/snapshot:** optional note

## Out of scope / blocked
- …

## Suggested next fixes (ordered)
1. …
```

3. In the chat reply: short verdict + top 3–5 findings + link/path to the report. Do not dump the entire checklist unless asked.

## Rules of engagement

- Prefer **observing** over fixing in the same turn unless the user asked to fix.
- Do not create git commits unless asked.
- Do not invent failures: if blocked (no API key, agent not running), mark blocked.
- Avoid destructive mass-delete of user sessions; delete only sessions created during the audit when testing delete.
- Keep the skill checklist in sync when major product flows change.
