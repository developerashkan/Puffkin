# Puffkin

**Breathe life into anything.** Point at a real object on your desk (or draw one in the air), blow
into the mic, and it inflates into a living 3D creature that stands up from the exact spot where
the object stood — the real object disappears from the video. Then grab it, throw it, stretch it,
or ignite a light blade from your fingertip and smash things in slow motion.

Everything runs locally in the browser: no account, no API, no server, no upload.

## Run

```powershell
npm install        # also copies the MediaPipe WASM runtime into public/wasm
npm run dev        # http://127.0.0.1:5180  (camera + mic need localhost or https)
```

The three MediaPipe models ship in `public/models` (Apache-2.0), so after `npm install` nothing is fetched from the network.

`http://127.0.0.1:5180/?demo` starts the no-camera demo (a rendered desk, mouse-driven virtual hand).

```powershell
npm test           # unit tests (vitest)
npm run build      # static build in dist/ — host anywhere, works offline
```

Browser e2e checks (real cutout model, real physics, simulated hands) — open the demo page, then in the console:

```js
const m = await import('/tests/e2e/flows.ts'); await m.runAll()
```

## Gestures

| Gesture | Does |
|---|---|
| Point at an object ~1 s (or click it) | Cut it out of the video as a sticker |
| Blow into the mic (or hold Space / the Blow button) | Inflate it; at full it stands up and comes alive |
| Point one finger and trace a loop in the air (Draw mode) | Your drawing becomes a creature |
| Pinch → move → release | Grab, carry, throw (hand speed = throw speed) |
| Two pinches | Resize, stretch and twist; over-stretch pops it |
| Point at a creature | Poke (it giggles and hops) |
| Open palm over it / held still elsewhere | Pet it / call everyone over |
| Blow (nothing inflating) | Wind pushes creatures back |
| **Fist, then flick the index finger out** | **Light blade** ignites; fast swings shatter creatures *and real objects* in bullet time; open hand to put it away |
| Body mode | Your silhouette is the level: bridge the lava so the critters reach the portal |

Demo keys: mouse = hand, hold left button = pinch, `P` point, `O` open, `F` fist (`F` then `P` = blade),
Shift = second hand, `1/2/3` modes, `Esc` cancel.

## How it works

- **Tracking** — MediaPipe Tasks (WASM, models in `public/models`): hand landmarker (21 points ×2),
  interactive segmenter (object under a point), selfie segmenter (body mode + hand occlusion).
- **Object → creature** — cutout mask → colour-based recovery of filled-in openings (mug handles) →
  outline + holes → Teddy-style inflation with a super-elliptic profile (Delaunay mesh with
  structured rim bands, watertight). The photo stays on the surface; edges are colour-bled so no background leaks.
- **"It got up"** — the object's footprint is inpainted (row-mirror + push-pull fill) and drawn
  under the live video; the floor is calibrated to the object's base.
- **Realism** — one composite pass: camera + inpaint patches + tone-mapped 3D + your hands in
  front (segmentation ∩ hand capsules) + sensor grain; light colour, exposure and reflections are
  estimated from the camera image; soft shadows + contact shadows.
- **Life** — Rapier physics, procedural two-bone IK legs/arms with stepping, googly eyes with a
  spring-driven loose pupil, squash & stretch, jiggle/poke vertex shader, a small wander/call brain,
  synthesized voice and sounds (WebAudio, no audio files).
- **Blade & shatter** — fist→point gesture, swept-segment hit tests, Voronoi shell fracture with
  per-shard rigid bodies (photo outside, clay inside), hit-stop + bullet time.

```
src/
  input/     camera & demo sources, hand tracking + gestures, simulated hands
  vision/    MediaPipe wrappers (local models)
  creature/  contour, inflation, anatomy, creature, limbs, factory (mask/stroke → creature)
  world/     stage (render/composite), physics, interaction, particles, viewport
  fx/        inpainting, light blade, shatter, recorder
  modes/     object/draw creation flow, body-world game
  audio/     blow detector, mic, synthesized sfx
  ui/        HUD, overlay, i18n (English / فارسی), theme
```

## Limits

- Transparent glass and objects that match the background segment poorly.
- The inpainted spot is a still patch: if the camera moves a lot, it no longer lines up.
- Hand occlusion and the person-safety check for the blade need the real camera (not testable in the demo).
