# Component Extract: Identify Reusable Components from a Design

Walk a design and identify the reusable components hidden inside it; emit a component inventory the user can turn into a component library or design system. Use this when the user has a finished page or flow and wants to "make it a system," "build a component library," or hand off structured pieces.

**Pages are arrangements of components.** Extracting them turns a pile of one-offs into something maintainable.

## Phase 1: Identify the surface

Determine the surface explicitly in scope — a single design, a multi-page flow, or a supplied collection. Use the authorized task context to build a mental model of the visual vocabulary in use.

## Phase 2: Walk the design and inventory

Section by section, for each visual element ask:

1. **Does this exact pattern appear more than once?**
2. **Could it reasonably appear elsewhere?** (A card style, form input, or header likely repeats even if it's in one place now.)
3. **Does it have variants?** (Button: primary/secondary/ghost. Card: with/without image.)
4. **Does it have states?** (Hover, active, disabled, focus, loading.)

Yes to any → component candidate. Group findings into the standard categories:

- **Foundational** — color, spacing, type, radius, shadow, and motion tokens (see `design-system-extract` for token-level detail)
- **Atoms** — button, input, checkbox/radio/toggle, select, tag/chip/badge, avatar, icon (sizes + set in use), link
- **Molecules** — form field (label + input + helper + error), card, toast/alert, modal, dropdown menu, tooltip, pagination
- **Organisms** — header/nav, footer, sidebar, tab group, table, form, hero, feature grid, empty state
- **Templates** — landing, detail, list/index, empty-state page

## Phase 3: For each component, document

- **Name** — short, conventional (e.g., `Button`, `FormField`)
- **Purpose** — one sentence on when to use it
- **Variants** and **sizes**
- **States** — default, hover, active, focus, disabled, loading (whichever apply)
- **Tokens used** — which color, spacing, type tokens it references
- **Composition** — what other components it's built from (e.g., `Card` uses `Button`)
- **Accessibility notes** — keyboard support, ARIA, contrast
- **Do / Don't** — at least one of each (e.g., "Don't stack two primary buttons in a row")

## Phase 4: Identify the gaps

Flag these as part of the deliverable — they're the work needed to turn the design into a real system:

- **Inconsistencies** — three slightly-different button styles where one should serve; recommend a canonical version
- **Missing states** — hover without focus, no disabled state
- **Missing variants** — e.g., delete actions in the design but no destructive button
- **Off-scale values** — spacing or sizes outside the established token scale; snap them

## Phase 5: Present and hand off

Present the inventory in the format the user requested, one section per component and structured as above. Do not create an additional process or reasoning document unless the user explicitly asks for one. When a visual component-library view is part of the requested deliverable, show each component with its variants and states.

Then suggest next steps: token extraction if not already done, building the library as real code, a polish review on the components, or making meaningful variants adjustable. Summarize: components inventoried by category, inconsistencies and gaps flagged, and the recommended next step.
