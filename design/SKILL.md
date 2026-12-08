---
name: founder-os-design
description: Brand and UI rules for Founder OS, the founder MIS dashboard. Use when building or restyling any screen, chart or asset for this product.
---

Read `README.md` in this folder, then `tokens.css`.

- Use tokens through `var()`; no raw hex in components.
- Reuse `web/src/components/` before adding a component.
- Forest (`--primary`) is the action color; one hero card per page. Gain/loss colors mean money direction only.
- Tabular figures for any column of numbers; Indian grouping for INR.
- Never compute totals in the frontend: numbers come from `run_metric`.
- No emoji, glass or uppercase headings. Gradients only on primary buttons, the hero card and swirl cards.
- `web/src/components/ui/fernly-project-dashboard.tsx` is the reference for the look only; build from `kit.tsx`, and add only screens the PRD's V1 scope lists.
