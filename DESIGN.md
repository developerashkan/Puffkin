# Puffkin design system

Adapted from the **Clay** reference (`~/.claude/skills/design-md/systems/clay.md`): cream canvas,
near-black ink CTAs, saturated single-colour accents, generous radii, no heavy chrome. Brand assets
of the reference are not used.

Tokens live in `src/style.css` (`:root` custom properties) and are read by canvas code through
`src/ui/theme.ts` — no raw hex values in components.

| Token | Value | Use |
|---|---|---|
| `--canvas` | `#fffaf0` | Pills, cards, hint bar, start screen |
| `--ink` | `#0a0a0a` | Text, primary button, active tab |
| `--brand-pink` | `#ff4d8b` | Pinch ring, aim ring, drawing ink, logo |
| `--brand-mint` | `#a4d4c5` | Blow meter, mic-on, body silhouette |
| `--brand-lavender` / `--brand-peach` / `--brand-ochre` / `--brand-coral` | | Hint accents, critters, confetti |
| radii | 8 / 12 / 16 / 24 / pill | Buttons 12, cards 24, controls pill |

Rules: UI floats over the live camera as cream pills with a soft shadow; the camera image is the
hero. Display type is Inter (or Segoe UI) 500 with negative tracking; Persian falls back to
Vazirmatn/Tahoma with RTL layout. Touch targets ≥ 44 px. `prefers-reduced-motion` disables UI animation.
