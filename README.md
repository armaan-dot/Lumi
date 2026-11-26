# Live Character Robot challenge: Lumi

| Deliverable (SUBMISSION.md) | Where |
|---|---|
| Source code + dependency declarations | [lamp/](lamp/) (`package.json`, `package-lock.json`) |
| Setup and run instructions for Ubuntu 24.04 | [lamp/README.md](lamp/README.md) and `lamp/scripts/install.sh` |
| Technical note: diagram, protocol, model-to-action, simulation, deployment, measurements, limitations | [lamp/docs/NOTE.md](lamp/docs/NOTE.md) and [lamp/docs/PROTOCOL.md](lamp/docs/PROTOCOL.md) |

The supplied brief, URDF and mesh are kept unmodified in [supplied/starter_pack/](supplied/starter_pack/).

Quick look without a camera, API key or Linux:
```bash
cd lamp && npm ci && npm start      # then open http://127.0.0.1:8765/?sim=1 and press A
```
