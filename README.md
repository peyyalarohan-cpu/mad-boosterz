# MAD BOOSTER

**Turn Every Device Into One Speaker**

Mad Booster is a browser-only distributed audio system: a Host captures an audio source that the browser/OS legitimately exposes, publishes one WebRTC audio stream to a LiveKit SFU, and up to 50 listener browsers receive it through a synchronized Web Audio playback pipeline.

> Mad Booster does **not** claim universal system-audio capture, physical device-volume control, DRM bypass, or sample-perfect speaker synchronization. See `docs/architecture.md` and `docs/browser-support.md`.

## What is implemented in this repository

- responsive Next.js/React Host and Listener UI;
- public room creation/join flow with QR code;
- browser capability detection and explicit capture modes;
- `getDisplayMedia()` capture with returned-audio-track validation;
- explicit microphone mode (never a hidden fallback);
- local Host audio level meter / silence indicator;
- LiveKit Host publisher and listener subscriber flow;
- listener user-gesture AudioContext unlock;
- Web Audio `MediaStreamAudioSourceNode -> DelayNode -> GainNode -> destination` pipeline;
- separate master, Host-assigned device, and listener-personal application gain;
- optional output-device routing when `AudioContext.setSinkId()` exists;
- NTP-like clock estimator with outlier rejection;
- WebRTC jitter/loss/jitter-buffer stats sampling;
- global target-delay coordinator with hysteresis;
- per-device manual calibration offsets;
- sync/network quality classifications;
- Socket.IO typed event schemas and server-side Host authorization;
- PostgreSQL/Prisma durable room metadata;
- Redis presence, capacity reservation, volatile telemetry, and Socket.IO multi-node adapter;
- 50 currently-connected listener limit;
- Host disconnect grace period and source-loss states;
- 4-hour inactivity expiration model;
- PWA manifest/service worker (live media is never cached);
- Prometheus API metrics plus LiveKit Prometheus configuration;
- Dockerfiles and development Docker Compose;
- production LiveKit/TURN example;
- Playwright multi-listener tests;
- LiveKit CLI 1-publisher/50-subscriber load-test script;
- physical device-lab and acoustic synchronization test plans.

## Repository layout

```text
apps/web                  Next.js PWA
apps/api                  Fastify + Socket.IO + Prisma + LiveKit token service
packages/contracts        shared Zod event/model contracts
packages/sync-engine      pure synchronization algorithms + unit tests
infra                     Docker Compose, Nginx, LiveKit configs
scripts                    load-test helpers
docs                       architecture and real-device validation plans
tests/e2e                  Playwright tests
```

## Local development

### Recommended: Docker Compose

Requirements: Docker with Compose v2.

```bash
cp .env.example .env
# Fill POSTGRES_PASSWORD, LIVEKIT_API_KEY and LIVEKIT_API_SECRET locally.
docker compose --env-file .env -f infra/docker-compose.yml up --build
```

Then open:

- Mad Booster: `http://localhost:8080`
- LiveKit signaling: `ws://localhost:7880`

Generate each value separately with `openssl rand -hex 32`. Compose constructs the database URL and passes the same LiveKit credentials to the API and media server.

### Local HTTPS

`localhost` is treated as a secure context for many web APIs, but real phones on your LAN access the computer by an IP/hostname and therefore need trusted HTTPS for several browser capabilities. Use a locally trusted certificate (for example, an internal development CA) and expose both the web origin and the LiveKit endpoint over TLS. Do not click through invalid-certificate warnings and call that production-equivalent testing.

## Production topology

Recommended DNS split:

```text
https://madbooster.example.com            -> web + API + Socket.IO ingress
wss://livekit.madbooster.example.com      -> LiveKit signaling endpoint
turn.madbooster.example.com               -> LiveKit TURN/TLS/UDP
```

The LiveKit node must also expose its WebRTC ICE ports (or configured UDP mux) directly through an appropriate network load balancer/firewall. A normal HTTP reverse proxy alone is not sufficient for WebRTC media.

Minimum production components:

- Next.js web deployment
- Node API replicas
- PostgreSQL
- Redis
- LiveKit SFU nodes
- STUN/TURN path
- HTTPS/WSS certificates
- L4/network exposure for LiveKit ICE UDP/TCP
- metrics collection / alerting

Use `infra/livekit.production.example.yaml` only as a starting point. Generate strong LiveKit keys and secrets, use trusted TLS certificates, and adjust public IP/network load-balancer settings for the cloud environment.

## Host capture behavior

The Host must explicitly click Start Broadcast and choose a source in the browser's native picker.

Mad Booster verifies:

```ts
const audioTrack = stream.getAudioTracks()[0];
```

If no audio track is returned, broadcast does not start and the Host sees the browser limitation message. Microphone capture is a separate explicit option.

For music, the publisher requests stereo and a 192 kbps maximum audio preset, disables DTX, and enables LiveKit's redundant-audio option where supported. Browser/LiveKit negotiation remains authoritative; Mad Booster does not perform brittle SDP rewriting to pretend every Opus parameter can be forced everywhere.

## Synchronization model

Mad Booster cannot make a slow Bluetooth output play earlier. It estimates unavoidable pipeline delay, chooses a bounded global target, and adds delay to faster listeners.

```text
intrinsic_i = jitterBuffer_i + browser/audioContext/output estimate_i + calibrated hardware estimate_i
extra_i     = clamp(globalTarget - intrinsic_i + manualFineTune_i, 0, maxExtra)
```

The room target uses a robust high percentile of stable listeners plus a safety margin. A pathological listener is marked out of sync instead of indefinitely raising global latency.

See `docs/architecture.md` for the full model and `docs/sync-test-plan.md` for physical measurement.

## Volume model

```text
effectiveGain = clamp(
  masterVolume * hostAssignedDeviceVolume * listenerPersonalVolume,
  0,
  1
)
```

This controls Mad Booster application playback only. It does not remotely change iPhone, Android, Windows, macOS, Bluetooth-speaker, or headphone hardware/system volume.

## Security

- room code is public join authority only;
- Host receives a cryptographically random 256-bit secret;
- only SHA-256 Host-token hashes are stored;
- Host commands are validated server-side;
- listener LiveKit grants are subscribe-only;
- Host LiveKit grants are publish-capable;
- all external Socket.IO events are schema validated;
- REST and socket events are rate-limited;
- no audio recording or server-side media archive is enabled;
- no invasive fingerprinting;
- PWA service worker never caches live media.

## Tests

Pure sync-engine tests run without external services:

```bash
npm run test -w @mad-booster/sync-engine
```

End-to-end tests require the complete Docker stack and Playwright browsers:

```bash
npm install
npx playwright install chromium
docker compose --env-file .env -f infra/docker-compose.yml up -d --build
npm run test:e2e
```

The E2E suite creates a Host, mocks only the browser share-picker media source for automation, joins 5 listeners, unlocks speakers, starts a LiveKit broadcast, and tests a listener network interruption. A second scenario joins 10 listeners.

### SFU load test

Install the current LiveKit CLI, export production/test credentials, then run:

```bash
LIVEKIT_URL=wss://livekit.example.com \
./scripts/livekit-load-test.sh
```

The script models Mad Booster's target: one audio publisher and 50 subscribers. Record SFU CPU, network throughput, memory, packet loss, connection establishment failures, and TURN usage during the run.

## Real-device acceptance gate

Do not label a browser/OS combination “tight sync supported” based only on automated tests. Complete the matrix in `docs/device-lab-test-plan.md`, then perform external-microphone pulse measurements from `docs/sync-test-plan.md`.

Bluetooth and mobile backgrounding are mandatory test cases.

## Hosting

This repository is ready to deploy to infrastructure and a domain you control. It cannot be permanently hosted on an OpenAI/ChatGPT-owned domain from this chat. For production, point your own domain (for example `madbooster.example.com`) at your deployment and use a dedicated LiveKit/TURN endpoint as described above.

## License

Original project code is available under the [MIT License](LICENSE). Third-party components retain their respective licenses.
