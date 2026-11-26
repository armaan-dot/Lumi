# Lumi: a live character around the 5-DOF lamp

On a laptop, Lumi notices when you look at it and greets you with motion, light, a sound effect, music and voice. It talks with you, remembers objects it saw through the camera, answers questions about them later, and carries out a spoken goal about the live scene ("shine your light on the mug"). For goals it looks, acts, and then looks again to check.

- Technical note (architecture, measurements, limitations): [docs/NOTE.md](docs/NOTE.md)
- Protocol: [docs/PROTOCOL.md](docs/PROTOCOL.md)

## Install and run on Ubuntu 24.04 (target)

```bash
git clone <this repo> && cd <repo>/lamp
scripts/install.sh            # apt deps, Node 22, Google Chrome, npm ci, systemd user service
nano .env                     # optional: ANTHROPIC_API_KEY=sk-ant-...  (file is mode 600, never committed)
systemctl --user restart lumi
google-chrome --app=http://127.0.0.1:8765     # click "Wake Lumi" (grants camera + mic)
```

- `scripts/install.sh --check` reports what is missing: Node, browser, camera, PipeWire, TTS voices, `.env` permissions, and whether the service is up.
- `scripts/install.sh --kiosk` also opens the page full-screen at every login.
- Logs: `journalctl --user -u lumi -f`.
- Health: `curl localhost:8765/healthz`.
- Metrics: `curl localhost:8765/metrics`.

Without an API key, Lumi runs in **MOCK mode**, which is labelled in the HUD. The body, engagement, audio and memory all work, but replies are canned.

The face model, MediaPipe WASM and three.js are vendored, so after install the only network traffic is:
- the Anthropic API, only with a key;
- Chrome's speech recognition, which streams mic audio to Google.

The typed box at the bottom left goes through exactly the same code path as speech. Use it when speech recognition is unavailable (for example in the Chromium snap).

### Cost controls
| Setting | Default | Effect |
|---|---|---|
| `LAMP_MAX_CALLS` | 200 | lifetime cap on API calls, persisted in `data/usage.json` across restarts |
| `LAMP_MAX_TOKENS` | 600000 | lifetime cap on input+output tokens |
| `LAMP_MOCK=1` | off | never call the cloud |

- Reaching a cap keeps Lumi in MOCK, even after restarts.
- An auth or billing error from the API switches it to MOCK until the next restart. It does not retry.
- At most 2 turns are in flight (one running, one waiting); further utterances are dropped with a note in the event log.
- Only Lumi's own page can connect to the brain.
- Delete `data/usage.json` to reset the counter.

## Demo script (≈ 2 minutes)
1. Sit in view but look elsewhere. The chip shows `AWARE`: Lumi turns towards you quietly with a dim light.
2. Look at the lamp for about half a second. The chip shows `ENGAGED` and you get a chirp, a perk-up gesture, a light flash, a music sting and a spoken greeting.
3. Hold up an object and say **"Lumi, look at this and remember it."** Thinking music plays while it leans in. It names the object, draws a box around it and adds it to the Memory panel.
4. Put the object down and chat. Later ask **"What colour was the thing I showed you?"** It answers from memory and glances at where the object was.
5. Put the object in view and say **"Shine your light on the mug."**
   - The plan appears in the Plan panel and the light spot moves onto the object.
   - Lumi re-checks the camera, corrects if needed, then celebrates.
   - If it can't reach the object, it says so.
6. Look away for a second. The chip shows `DRIFTING`: the light dims and the head tilts. Stay away and it disengages with a sigh and a droop. Look back quickly and it perks up without a second greeting.

No camera? Open `http://127.0.0.1:8765/?sim=1` and use the keys:
- **A**: attend
- **L**: look away
- **N**: nobody
- **X**: switch to the real camera

## Measuring on the target
```bash
scripts/measure.sh 180 &        # CPU (per-second /proc deltas) + PSS of brain and whole browser tree
# In the page: press 1 when you start looking at the lamp, 0 when you look away or leave.
# Alternate ~20 s blocks (screen, keyboard, phone, head turned, out of frame, short glances), talk a few turns.
npm run score                   # precision/recall, time-to-engage/drift, false greetings, per-turn latency
```

## Tests
| Command | What it covers |
|---|---|
| `npm test` | Engagement state machine, plan validation, geometry, memory hardening, goal verification logic, turn-queue bound, spend guard. No browser needed. |
| `npm run e2e` | Starts its own mock brain on port 8799 with a temp data folder and drives headless Chrome/Edge through the whole demo with a fake camera. Checks origin rejection, engage → observe → goal → recall → drift, latency metrics, and the body parking itself when the brain dies. |
| `npm run torque` | Static holding torque per posture and gesture, from the URDF's inertials and effort limits. |
| `npm run smoke:cloud` | 4 real API calls (converse, look, plan, verify) on a synthetic scene. Counts against the cap. |

## Layout
```
server/   brain (Node): index.js  character.js  engagement.js  llm.js  memory.js  actions.js  env.js
web/      body + senses (browser): body.js (URDF sim, IK, limits)  motion.js  perception.js  audio.js  main.js
robot/    supplied URDF + STL (unmodified)
scripts/  install.sh  lumi.service  lumi-kiosk.service  measure.sh  score.mjs
test/     run.js  brain.mjs  e2e.mjs  torque.mjs  cloud-smoke.mjs  ikbench.mjs  poses.mjs
```

## Config
| Env | Default | |
|---|---|---|
| `ANTHROPIC_API_KEY` | – | cloud mode; unset ⇒ MOCK |
| `LAMP_CHAT_MODEL` | `claude-haiku-5-5` | intent routing + spoken reply |
| `LAMP_VISION_MODEL` | `claude-sonnet-5-5` | look / plan / verify |
| `PORT`, `HOST` | 8765, 127.0.0.1 | |
| `LAMP_DATA` | `./data` | memory + usage counter |
