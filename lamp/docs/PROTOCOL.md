# Protocol (brain ⇄ page), version 1

One WebSocket (`/ws`). Each frame carries one UTF-8 JSON message, and `type` selects the message kind. Commands that need a completion carry an `id`, and the page echoes it back in the completion message. The brain never assumes a shared clock. `x,y` are **normalised image coordinates**, with (0,0) at the top left.

## Roles
| Role | Today | On a physical lamp |
|---|---|---|
| Brain | `server/*.js`: engagement, character, memory, planning, cloud calls | unchanged |
| Body | `web/body.js`: URDF kinematics, IK, joint/velocity/acceleration limits, light | realtime controller mapping `body.*` and `light` to servo and LED commands |
| Senses | `web/perception.js`, `web/audio.js`: camera, mic, speaker in the browser | V4L2 / ALSA processes speaking the same `percept.*` messages |

The brain never sends joint angles, so swapping the body changes no brain code.

## Connection
- The page sends `hello{v:1}`, and the brain replies `welcome{v:1}`. On a version mismatch the brain closes the socket with code **4001**.
- There is one page at a time. A newer page replaces the older one, which receives close code **4000** and does not reconnect, so there is no reconnect ping-pong.
- Only same-origin pages are accepted (`http://127.0.0.1:<port>` and `http://localhost:<port>`, plus any in `LAMP_ORIGINS`). This stops another website in the same browser from driving the brain or spending API credits.
- The brain pings every 5 s and drops half-open sockets. Messages are capped at 4 MB.
- While disconnected, the page buffers up to 50 non-periodic messages. Periodic ones (`percept.face`, `body.state`, `perf`) are never buffered, since they are stale by the time the socket returns.
- **Body watchdog:** if nothing arrives from the brain for 3 s, the page parks the lamp in `rest`, its lowest holding-torque posture, and dims the light.

## Page → brain
| type | fields | rate |
|---|---|---|
| `hello` | `v` | on connect |
| `percept.face` | `t, present, attn(0..1), cx, cy, yaw, pitch, gazeH, gazeV, fps, inferMs` | ≈10 Hz |
| `percept.speech` | `text, final, conf` | per STT result |
| `ui.text` | `text` | typed substitute for speech (same path) |
| `ui.reset` | – | clear scene memory |
| `label` | `v∈{0,1}` | ground-truth key presses for `npm run score` |
| `body.state` | `joints{base,shoulder,elbow,neck,head}(rad), aim{x,y}, light` | 10 Hz |
| `body.done` | `id, aim{x,y}, err(rad), reachable` | when a `body.aim` settles (or at once for `track`) |
| `say.started` / `say.done` | `id` | TTS lifecycle |
| `frame` | `id, jpeg(base64), w` | reply to `capture` |
| `perf` | `data{renderFps, faceHz, inferMs, sttError}` | 2 Hz |

## Brain → page
| type | fields | notes |
|---|---|---|
| `welcome` | `v` | handshake reply |
| `body.aim` | `id, x, y, dur, gain?, track?` | aim the head and light at an image point. The body does IK and limits. `track` = person-following: `body.done` comes back immediately |
| `body.posture` | `name∈{sleep,rest,alert}` | posture prior for IK; `sleep` also releases the aim |
| `body.release` | – | drop the current aim target |
| `body.gesture` | `name∈{nod,shake,wiggle,perk,droop,tilt,think,lean_in,point}` | additive keyframe clips (`web/motion.js`) |
| `light` | `color(#hex), intensity, pattern∈{solid,pulse,breathe,flash}` | |
| `say` | `id, text, voice{rate,pitch}` | the page closes the mic while speaking (no self-hearing) |
| `sfx` | `name∈{chirp_up,chirp_down,blip,boop,found,whoosh}` | |
| `music` | `name∈{hello,think,celebrate}, action∈{play,stop}` | `think` loops until stopped; ducked under voice |
| `listen` | `on` | the brain's intent to listen |
| `capture` | `id, width, reticle{x,y}?` | `reticle` = draw the light spot into the frame |
| `ui.state`, `ui.caption`, `ui.event`, `ui.plan`, `ui.memory`, `overlay` | | visualisation only; `ui.state` at 5 Hz also serves as the brain's heartbeat |

## Timeouts and failures
| Wait | Timeout | On timeout |
|---|---|---|
| `say` → `say.done` | 20 s | the turn continues; the page caps a stalled utterance at 4 s + 120 ms/char |
| `body.aim` → `body.done` | 8 s (the body itself reports by 6 s) | the goal loop says "my body stopped answering" and ends |
| `capture` → `frame` | 8 s | "my camera isn't giving me a picture" |

If the page disconnects, every pending wait resolves at once as a timeout and queued work is skipped.

## Model → action boundary
The LLM emits **plans in a closed vocabulary** (`aim, light, gesture, sfx, say, hold`; at most 8 steps), never joint angles. `server/actions.js::validatePlan` clamps ranges, drops unknown actions, and caps text and step counts. Verifier output is range-checked before it can move the body. The body re-validates physically: soft joint limits, velocity and acceleration limits, and IK reachability (`reachable:false` beyond 3° of residual error).
