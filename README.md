# Puffkin

**Breathe life into anything.** Point at a real object on your desk (or draw one in the air), give
it a puff of breath, and it inflates into a living 3D creature that stands up from the exact spot
where the object stood — the real object disappears from the video. Grab it, throw it, stretch it,
talk to it, slice it in half with a light blade in slow motion, or leave the creatures alone and
watch them build things together.

Everything runs locally: no account, no cloud API, nothing uploaded.

## Run

```powershell
npm install          # copies the WASM runtimes, fetches Whisper base (~73 MB) and the Persian voice (~63 MB)
npm run fetch-voice -- small  # optional: Whisper small (~240 MB), much better Persian
npm run dev          # http://127.0.0.1:5180  (camera + mic need localhost or https)
```

Talking needs [Ollama](https://ollama.com) running locally (`ollama serve`). Puffkin picks the
lightest chat model you have (e.g. a 2B Q4 model); force one with `?llm=<model name>`.

`http://127.0.0.1:5180/?demo` starts the no-camera demo (a rendered desk, mouse-driven virtual hand).

```powershell
npm test             # unit tests (vitest)
npm run build        # static build in dist/
```

Browser e2e checks (real models, real physics, simulated hands) — open the demo page, then in the console:

```js
const m = await import('/tests/e2e/flows.ts'); await m.runAll()
```

Quality harness — scores what you see and hear, so every round of changes can be compared:

```js
const q = await import('/tests/e2e/quality.ts'); await q.runQuality()
```

| Check | Measures |
|---|---|
| `texture(kind)` | streaks at the rim, sensor noise, a finger pointing at the object leaking into the skin or the shape (vs. the raw camera pixels) |
| `identity()` | what each demo object is recognised as and whether its 3D form fits (cylinder mug, slab phone, disc watch) |
| `persianVoice()` | Persian neural voice: synthesis time and intelligibility (speech → Whisper → character error rate) |
| `englishVoicePick()` | macOS singing novelty voices are never used |
| `life()` | creatures roam and do their own pastimes, with and without your hand around |
| `talk()` | "Thinking…", nothing you said written on screen, a "…" over the creature, reply latency |

## Gestures

| Gesture | Does |
|---|---|
| Point at an object ~1 s (or click it) | Cut it out of the video as a sticker |
| One or two short puffs (or hold Space / Blow) | It inflates, stands up and comes alive |
| Point one finger and trace a loop in the air (Draw mode) | Your drawing becomes a creature |
| Pinch → move → release | Grab, carry, throw |
| Two pinches | Resize, stretch, twist; over-stretch pops it |
| Point at a creature · open palm over it · palm held still | Poke · pet · call everyone over |
| Fist near a creature | It cowers |
| **Fist, then flick the index finger out** | **Light blade.** A deliberate fast swing through a creature cuts it cleanly in half (sponge-cake inside): the legs run around in panic, the half with the eyes lies there confused. Open your hand to put it away |
| Hit it with your hand (any direction) | It flies off at your hand's speed; if it crashes into something it yells and gets upset (frown, angry brows, steam, keeps away from your hand) |
| Pick an upset creature up gently and set it down · pet it | It cheers up and thanks you |
| Hold **Talk** (or T) and speak, Persian or English | The creature nearest your hand answers in your language, in character for what it is (a mug talks coffee, a watch knows the time, a phone worries about its battery). What you said is never written on screen; a "…" shows while it thinks |
| Just watch | They roam the desk and do what their kind enjoys: a mug sips (steam), a watch ticks and marches, a phone takes selfies and buzzes, a book reads, a plant sunbathes, a duck quacks |
| Leave them alone ~6 s | They form a little society: fetch bricks, build a tower or wall, chat, nap, dance, prank |
| Body mode | Mini versions of you (your live face, your shirt) walk on your silhouette — bridge the lava |

Demo keys: mouse = hand, hold left button = pinch, `P` point, `O` open, `F` fist (`F` then `P` = blade),
Shift = second hand, `1/2/3` modes, `Esc` cancel.

## How it works

- **Off the main thread** — every model runs in Web Workers (MediaPipe hands / cutout / person /
  face / classifier, Depth Anything V2 Small, Whisper). Models warm up on the loading screen; the
  page never freezes while a creature is built.
- **Object → creature** — cutout mask (a finger pointing at the object is cut out of it) →
  colour-based recovery of filled-in openings (mug handles; shading on the object itself is never
  carved) → outline + holes → **what is it?** (MobileCLIP zero-shot over desk objects, backed up by
  the outline: a side handle = mug, a clean upright rectangle = phone) → a 3D form that matches
  (a mug is a cylinder, a phone a bevelled slab, a watch a disc; otherwise a plump balloon shaped by
  monocular **depth**) → a clean surface: only trusted pixels (no rim fringe, no finger), the rest
  filled by pull-push inpainting, then edge-preserving denoising.
- **"It got up"** — while the real object is still there, its footprint is **inpainted live** in the compositor every frame by
  mirroring the current video across the footprint's edges (no frozen patch, no ghost); the floor
  is calibrated to where the object stood. The footprint is checked against how the object looked;
  as soon as the real object is moved away (or the camera moves) it is dropped, so no broken patch stays.
- **Realism** — one composite pass: camera + live inpainting + tone-mapped 3D + your hands in front
  (segmentation ∩ hand capsules) + sensor grain; light colour, exposure and reflections from the camera.
- **Physics & life** — Rapier; walking is applied every physics substep with state-dependent
  friction (grippy when standing, no sliding on landings); soft-body secondary motion (the body lags
  and wobbles back), bouncy stride, idle behaviours (look around, dance, stretch, nap), flinch and
  cower reactions, two-bone IK legs/arms, googly eyes with a loose pupil.
- **Blade** — fist→point gesture, swept-segment hit tests; cuts only when deliberate; the mesh is
  split along the cut plane with closed caps (`src/fx/slice.ts`); hit-stop + bullet time.
- **Society** — per-creature Q-learning over high-level actions with personality biases and softmax
  exploration; rewards come from the physics world (bricks placed, height records shared,
  collapses). Conversations are generated live by the local LLM from each creature's persona
  (what object it is, per the on-device classifier), memory and recent events — nothing scripted.
- **Voice** — push-to-talk capture (a short pause ends your turn) → Whisper (local, multi-threaded
  thanks to cross-origin isolation) → Ollama (model preloaded, small context, short replies) →
  Persian: a Piper neural voice (VITS + espeak-ng in WASM); English: the best local system voice
  (never the singing novelty voices) — quick and clear, a little voice colour per creature.

```
src/
  vision/    worker (MediaPipe, depth), build pipeline, client
  voice/     Ollama client, Whisper worker + capture, speech synthesis
  society/   society: learning agents, bricks, conversations
  creature/  contour, inflation, body data, creature, limbs, factory
  world/     stage (render/composite), physics, interaction, particles, viewport
  fx/        light blade, slicing, shatter, recorder
  modes/     creation flow, body world + mini-me critters
  input/     camera & demo sources, hands + gestures, simulated hands
  audio/     blow detector, mic, synthesized sfx
  ui/        HUD, overlay, i18n (English / فارسی), theme
```

## Limits

- Transparent glass and objects that match the background segment poorly.
- The inpainted spot assumes a mostly still camera.
- Persian speech recognition is much better with `npm run fetch-voice -- small`.
- Hand occlusion, the live face/shirt of the mini-me critters and the person-safety checks need
  the real camera (not testable in the demo).
