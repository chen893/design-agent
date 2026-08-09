# Make Tweakable: Add In-Design Tweak Controls

Add a floating control panel to a finished design that lets the user adjust selected aspects live — colors, fonts, spacing, copy, layout variants, feature flags. Use this when the user wants to "play with options," "see different versions," or compare visual choices. **One file, many variants** — no v1.html / v2.html / v3.html scatter.

## Phase 1: Identify what should be tweakable

Confirm with the user — or propose and check — which aspects to expose: color (primary, accent, background tone), typography (family, base size, scale ratio), density (tight / normal / loose), layout variant, component variants (filled/ghost buttons, card treatment), copy (headline, subhead, CTA text), feature flags (show/hide sections).

**Keep the tweak surface small** — 3–8 controls. A few meaningful axes to explore, not a Figma clone. If the user didn't ask for tweaks but the design has obvious axes of variation, add 1–2 by default to surface interesting possibilities.

## Phase 2: Design the tweak panel

The panel lives inside the page, floating (typically bottom-right), semi-transparent with a subtle border, and titled **"Tweaks"**. Include a compact page control to show or hide it. Use the right control per value type: color picker for colors; dropdown or button group for fonts and variants; slider with sensible min/max for numbers; toggle for booleans; text input for copy. Keep controls compact — a narrow stacked column beats a sprawling panel.

## Phase 3: Wire up the live updates

Use CSS custom properties for visual tokens so everything referencing them updates:

```js
document.documentElement.style.setProperty('--tweak-primary', newColor);
```

For non-CSS values (copy, layout variants, feature flags), use JS state with re-render or DOM manipulation.

## Phase 4: Keep the controls self-contained

Use ordinary page event handlers to open and close the panel and update values. Store tweak values in one state object so reset, import, or export behavior can be added without coupling the controls to the rest of the page.

## Phase 5: Persist values locally

Define plain defaults and persist user changes with local page storage when reload persistence is useful:

```js
const TWEAK_DEFAULTS = {
  "primaryColor": "#D97757",
  "fontSize": 16,
  "dark": false
};

const savedTweaks = JSON.parse(localStorage.getItem('design-tweaks') || 'null');
const tweaks = {...TWEAK_DEFAULTS, ...savedTweaks};
```

Persist after each meaningful change, and provide a reset action that restores `TWEAK_DEFAULTS`. Keep persistence optional when the prototype should start clean each time.

## Phase 6: Hide the controls when off

With Tweaks turned off, the panel is entirely hidden — not dimmed or collapsed to a corner. The small show control may remain only when the user needs to reopen it; omit all tweak chrome from presentation or export modes.

## Phase 7: Verify and summarize

Toggle the panel with its page control; change each tweak and confirm it updates live; reload and confirm values persist when enabled; reset to defaults; check the design reads as a finished artifact with the panel off.

Summarize: tweaks exposed and their value types, defaults, tweaks considered but excluded (and why), whether the set covers the user's exploration axes.
