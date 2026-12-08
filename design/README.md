# Founder OS design system

For a founder closing the month: dense with numbers, quiet everywhere else.
The brand idea is **the closed book**: every rupee accounted for, ruled and
aligned. "Founder OS" is still the working name.

| Path | What it is |
|---|---|
| `tokens.css` | Color, type, space, radius, motion. Light and dark. The app imports it. |
| `assets/` | Logo mark and lockup (SVG) |
| `preview/` | One card per topic: brand, color, type, components |
| `SKILL.md` | Entry point for an agent building UI with this system |

The components themselves live in `web/src/components/`; they are the UI kit.

## Voice

Say what the number is and what to do about it.

- Plain and specific: "14 transactions need a category", not "Action required".
- Sentence case everywhere. No uppercase headings, no emoji, no exclamation marks.
- Name things as the founder does. Their category names beat ours.
- Buttons are verbs: "Sign in", "Review 14", "Export for CA".
- Errors say what happened and the next step. Never "Something went wrong".
- Empty is not zero: if a role cannot see a number, say so; never show ₹0.

## Logo

The mark is three ruled ledger lines with a closing dot: an account balanced.
Use the lockup on sign-in and the sidebar; the mark alone as favicon. The SVG
lockup has dark text, so use it on light backgrounds only (the app draws its
own theme-aware version). Keep
clear space equal to one line's height. Do not recolor the lines individually,
rotate or outline it.

## Color

The palette is **Forest**, taken from the Fernly dashboard reference
(`web/src/components/ui/fernly-project-dashboard.tsx`): one deep green accent
(`#1d7347`) on green-tinted greys. Every other step is mixed from it in
`tokens.css`, so changing the accent means changing one line.

| Role | Token | Use |
|---|---|---|
| Ink | `--foreground` (`--fg1`), `--fg2`, `--fg3` | Text, values |
| Panel | `--muted` | Sidebar, header and the main panel cards sit on |
| Card | `--card` | Cards |
| Forest | `--primary`, `--primary-strong`, `--forest-*` | Actions, current nav, the hero card |
| Gain / loss | `--gain`, `--loss` | Direction of money only |
| Attention | `--attention` | Needs review, payments due |
| Info | `--info` | Suggestions waiting to be checked |

- Forest is for things you can click, the current selection and the one hero
  card per page (the first stat tile). Not general decoration.
- Gain is forest green too, so a gain never stands alone: it always travels
  with a sign, arrow or word.
- Money in a table is not colored by default; only direction `+` rows are.
- Gradients only where Fernly has them: primary buttons, the hero card and the
  swirl cards (sign-out, COD). No glass, no side-stripes.

## Charts

- Dashboard and Analytics use the same pill bars (`web/src/components/viz.tsx`):
  one series per chart in `--chart-1` (forest), the selected bar in
  `--primary-strong`, the comparison period as a hatched bar beside it.
  Compare categories with ranked horizontal bars plus a table, not stacked
  bars: the forest steps alone do not pass the color-vision checks.
- A measure that can go negative (EBITDA, CM1, net cash flow) keeps its
  series color above zero; months below zero hang under a dashed zero line in
  loss red, so a loss never needs a legend to read.
- A single measure across categories uses one hue, sorted, with value labels.
- One y-axis per chart. Pill bars are zero based, with a tooltip on hover or
  focus, a readout line and a "Show table" view.
- Two or more series get a legend. Every chart has a tooltip and a table view.
- The palettes pass color-vision checks in both themes (slot 4 against slot 1
  is a warning, fine with legends and labels); revalidate if changed.

## Type

| Family | Where |
|---|---|
| Bricolage Grotesque 600 | Page titles, headline figures |
| IBM Plex Sans 400/500/600 | Everything else |
| IBM Plex Mono 400 | References: UTR, AWB, invoice numbers |

Numbers in columns use `font-variant-numeric: tabular-nums`, right-aligned.
Money is Indian grouping (₹6,43,400); tiles may abbreviate (₹6.43 L, ₹1.2 Cr)
and always give the exact value on hover. Format from integer paise.

## Layout

- Fernly's frame: a `--muted` sidebar panel, header panel and main panel with
  `--radius-panel` corners; cards inside are borderless `--card` with
  `--radius-card` (20px), 20px padding and `--shadow-card`.
- Controls: 44px pill buttons (`btn-primary`, `btn-quiet`), `--radius-control`
  fields on `--muted`. Status pills stay small.
- Sidebar from 1024px; below it a floating tab bar with every page and
  Sign out.
- Nav order: Analytics, Dashboard, Transactions. Only V1 screens; people only
  see pages their permissions allow. Fernly gave the look, not its pages.
- Filters sit in one row above what they filter.

## Motion

Uses `motion` (`motion/react`). Pages stagger their cards in; the nav rail,
segmented controls and tab bar slide with `layoutId`; bars and gauges grow from
zero once. Nothing loops. `MotionConfig reducedMotion="user"` turns movement
off for people who ask for that, and hover states stay as color changes.

## Icons

Lucide, 1.75px stroke, 16 or 20px, beside a label. No decorative icons.

## Accessibility

Focus ring: 2px `--ring`, 2px offset, never removed. Body text meets 4.5:1.
No state is communicated by color alone.
