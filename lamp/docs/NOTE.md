# Lumi: technical note

## 1. Scope
**Built:** all five moments in one continuous interaction. Engagement runs on local face and gaze tracking with a hysteresis state machine. The acknowledgement combines motion, light, SFX, music and voice. Lumi holds a spoken conversation, keeps a scene memory and recalls it later. For goal-directed action it looks, plans, acts and looks again, then a geometric check confirms the result.
**Left out on purpose:** offline speech-to-text, barge-in, physics simulation, more than one person, depth estimation, and recognising people across sessions.

## 2. Architecture and data flow
```
 Browser page: senses + body (one process tree)                Brain: Node, localhost only
 ┌────────────────────────────────────────────────┐            ┌─────────────────────────────────┐
 │ camera → MediaPipe face (WASM, CPU, ~17 Hz)    │ percept.*  │ Engagement FSM (pure, tested)   │
 │ mic → Web Speech STT;  speechSynthesis TTS     │ ─────────► │ Character: beats, turns, goals  │
 │ WebAudio SFX + music (ducked under voice)      │  JSON/WS   │ Memory (JSON file, atomic)      │
 │ three.js body: URDF, IK, joint/vel/acc limits  │ ◄───────── │ validatePlan (closed vocab)     │
 │ watchdog: brain silent 3 s → park in `rest`    │ body.*,say │ Spend guard (persistent cap)    │
 └────────────────────────────────────────────────┘  capture   └──────────────┬──────────────────┘
        JPEG leaves the page only on `capture` (look / goal)                  │ HTTPS
                                                                    Anthropic API: Haiku-class (chat)
                                                                    Sonnet-class (look / plan / verify)
```
**Who owns what.** The page owns sensors, actuators and every physical limit. The brain owns every decision about what the character does. The cloud handles only open-ended understanding. Nothing that needs a response under 100 ms goes to the cloud. The "heard you" blip, the light and the thinking gesture all fire locally as soon as speech ends.

**Protocol** ([PROTOCOL.md](PROTOCOL.md)). One WebSocket carries JSON with a version handshake (`hello{v}` → `welcome{v}`). Completions are matched by id (`body.done`, `say.done`, `frame`), so no shared clock is needed. Commands are intent-level ("aim at image point", "gesture: nod") and never joint angles, so the simulated body can be replaced by a hardware controller behind the same messages. The server accepts only its own page's Origin, caps payloads, pings every 5 s, and drops engagement beats that went stale while queued.

## 3. Model → action
The LLM's plans use a closed vocabulary: `aim | light | gesture | sfx | say | hold`, at most 8 steps. `validatePlan` clamps values and drops anything it doesn't recognise. The body re-checks soft limits, velocity (70% of the URDF limit), acceleration and reachability.

**Goal loop:** capture → plan → execute → capture again with the light spot drawn in → the verifier reports where the target is *now* → the brain checks the achieved spot against that point **numerically**, so a model fooled by the drawn ring cannot end the loop → up to 2 corrections, then an honest failure line. It aborts if the person leaves, and plan `say` steps may not claim success before verification.

## 4. Key choices and tradeoffs
| Choice | Why | Cost |
|---|---|---|
| Browser = body + senses, Node = brain | Camera, mic, speaker, WebGL, WASM and TTS come with no native build; the page is also the visualiser | Two processes; STT quality depends on the browser |
| Native install + systemd user units (no Docker) | Camera, PipeWire and display passthrough into a container is fragile on 24.04; systemd gives restart, journald, resource caps, boot start | Host drift; mitigated by a lockfile, pinned SDK and `install.sh --check` |
| Web Speech STT, Chrome .deb | Works now; the timebox didn't allow a whisper.cpp path (~4–6 h plus an untestable native build) | Mic audio goes to Google; the Chromium snap often lacks it (typed input stays available) |
| Engagement local, cloud on demand | No video leaves for engagement; latency; works offline | Gaze from head pose and eye blendshapes is coarse |
| Fixed-camera plane model (depth 1.2 m) | Laptop camera is not on the head; absolute aim avoids re-centring runaway | Depth is assumed; objects far off that plane get a parallax error |
| **Data sent to the cloud** | Chat: utterance, ≤12 recent lines, memory text. Vision: one ≤640 px JPEG per look, plan or verify, user-initiated only. Untrusted text is fenced in `<untrusted>` | Frames leave the machine on request |
| Spend guard | Calls and tokens are counted in `data/usage.json` across restarts. Cap: 200 calls / 600 k tokens (configurable). A 401/402/403 or billing error switches to MOCK until restart. At most 2 turns in flight | The demo degrades to canned replies when the cap is reached |

## 5. Measurements
Dev laptop (Windows, headless Edge, SwiftShader software GL as the no-GPU worst case) unless stated.

| What | Result | How |
|---|---|---|
| Tests | 20 unit/behaviour tests and 12 end-to-end checks pass | `npm test`, `npm run e2e` (real browser, fake camera, mock LLM) |
| Cloud latency (real API, one run each) | converse 0.5–0.7 s · look 2.3 s · plan 1.3 s · verify 1.4 s | `npm run smoke:cloud`, 640×480 scene |
| Cloud grounding | Mug found at x=0.26 (drawn at 0.26). Spot on the book was correctly judged not done | same |
| Tokens | 4 calls = 3.2 k in / 0.6 k out | same |
| IK | 200 random targets: mean 0.65 ms, worst 2.5 ms; residual ≤ 0.4°; 0% unreachable at 3° tolerance | `test/ikbench.mjs` |
| Engagement timing (simulated attention) | engage 0.70 s after looking (0.5 s dwell + smoothing); drift 0.88 s after looking away | `npm run score` on the e2e session |
| Brain process / render | 63 MB RSS after the full e2e flow / ≈ 20 fps software GL, face loop 17 Hz | `/metrics`, HUD |

**Holding torque from the URDF** (gravity only, `npm run torque`). Shoulder effort is 12 N·m, elbow 9 N·m.

| Pose | Shoulder | Elbow |
|---|---|---|
| `rest` | 0.6 N·m (5%) | 3.1 N·m (34%) |
| `alert` | 1.4 N·m (12%) | 2.6 N·m (29%) |
| `alert+lean_in` (worst gesture) | 3.2 N·m (26%) | 2.4 N·m (27%) |
| Worst inside the soft limits | 8.9 N·m (74%) | 4.6 N·m (51%) |

`rest`, not `sleep`, has the lowest total holding torque, so the comms-loss watchdog parks there.

**Still to measure on the target** (instructions in the README):
- Real-face precision and recall: press `1`/`0` while looking at or away from the lamp, then run `npm run score`.
- Speech-end → first voice with real STT and TTS: recorded per turn as `firstVoiceMs`.
- CPU and PSS of the brain and browser on the 4-core / 8 GB Ubuntu laptop: `scripts/measure.sh`.

## 6. Limitations and physical reasoning
- **Simulation only.** No gravity, backlash or collision is simulated. On hardware, shoulder and elbow need gravity compensation: the elbow holds 30–35% of its effort limit in every pose. The trajectory limits here already respect the URDF velocities. The camera would need hand-eye calibration; here it is assumed fixed beside the lamp.
- **Verification uses a drawn spot.** The real camera can't see a simulated beam, so the spot is drawn into the frame. On hardware the real beam replaces it, and the geometric check stays the same.
- **Speech.** STT and TTS depend on the browser. There is no barge-in: the mic is closed while Lumi speaks.
- **Memory.** Objects are identified by label and colour, so two identical mugs merge into one record.
- **Engagement constants** are reasoned, not yet fitted to labelled data. Tracking is single-person, and low light or glasses weaken the gaze signal.
