# Mad Booster — Architecture and Feasibility

## 1. Feasibility

Mad Booster is feasible as a browser-only distributed audio transport, with an important limitation: the Host browser can only capture audio sources that the browser and operating system expose to `getDisplayMedia()` or another standard Web API. The product must never promise universal system-audio capture.

The listener side is more broadly feasible: modern browsers can receive WebRTC audio and play it after an explicit user gesture. Tight acoustic synchronization is possible only approximately because network jitter, browser jitter buffers, OS audio pipelines, Bluetooth buffers, device hardware, browser throttling, and power-saving are outside JavaScript's full control.

A credible browser-only goal is:

- robust one-to-many music transport;
- 50 listeners per room;
- sub-second end-to-end latency in typical conditions;
- configurable deliberate buffering for tighter listener-to-listener alignment;
- automatic timing estimates plus manual device calibration;
- graceful degradation when a browser lacks capture, sink selection, output latency, wake lock, or jitter-buffer controls.

It is not credible to promise:

- arbitrary app/system capture on every OS/browser;
- sample-perfect physical synchronization across arbitrary devices;
- accurate Bluetooth hardware latency discovery from JavaScript;
- remote control of physical phone/laptop system volume;
- bypass of DRM/protected media capture restrictions.

## 2. Host capture strategy

Runtime capability detection is authoritative. The UI may offer likely choices, but success is defined only after a returned `MediaStream` contains an audio track.

Preferred order:

1. App/window-specific or browser-tab audio, when offered by the browser.
2. System/screen audio, when the OS/browser exposes it.
3. Explicit microphone mode, only when selected by the Host.

Host capture request:

```ts
navigator.mediaDevices.getDisplayMedia({
  video: true,
  audio: {
    suppressLocalAudioPlayback: false,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
  systemAudio: 'include',
  windowAudio: 'window',
  surfaceSwitching: 'include',
});
```

These values are hints. The selected browser may ignore unsupported fields. After selection:

```ts
const audioTrack = stream.getAudioTracks()[0];
if (!audioTrack) {
  // Show unsupported capture guidance.
}
```

No hidden microphone fallback is permitted.

### Browser/OS practical support model

- Desktop Chromium (Chrome/Edge): primary Host target. Tab audio is the most dependable web-only path. System/window audio depends on OS/browser version and the surface the user chooses.
- Firefox: do not assume screen-share audio. Runtime detection must expect zero returned audio tracks.
- Safari/macOS: screen/system capture permissions and capabilities differ by Safari/macOS version. Treat capture as capability-based and validate returned tracks.
- iPhone/iPad/Android: excellent listener candidates, but not reliable universal Host system-audio capture targets. The Host UI should recommend supported desktop Chromium when external-app audio cannot be captured.
- DRM/protected content may be silent, blocked, unavailable, or restricted by the provider/browser. Mad Booster does not circumvent it.

## 3. SFU choice: LiveKit

Use self-hosted LiveKit.

Reasons:

- mature WebRTC SFU with JavaScript client SDK;
- one Host publish, many listener subscriptions;
- Redis-backed multi-node deployment support;
- built-in production deployment guidance for STUN/TURN/TLS;
- per-track receiver statistics;
- receiver/playout-delay APIs useful to a synchronization controller;
- production operational tooling and load-test tooling;
- simpler implementation and maintenance than building a custom mediasoup signaling/control layer for this product.

For Mad Booster's target of one audio publisher and up to 50 subscribers, a single appropriately sized SFU node per room is a good fit. Horizontal scaling adds capacity for more rooms, not an artificial million-user-room design.

## 4. High-level architecture

```text
┌──────────────────────────────────────────────────────────────┐
│                         HOST BROWSER                         │
│  CaptureService -> MediaStreamTrack -> LiveKit publisher     │
│  Local level meter / capture diagnostics                     │
└──────────────────────────────┬───────────────────────────────┘
                               │ WebRTC / Opus
                               ▼
                    ┌─────────────────────┐
                    │    LIVEKIT SFU      │
                    │  + STUN/TURN path   │
                    └─────────┬───────────┘
                              │ one forwarded audio stream per listener
          ┌───────────────────┼────────────────────┐
          ▼                   ▼                    ▼
┌────────────────┐  ┌────────────────┐   ┌────────────────┐
│ Listener 1     │  │ Listener 2     │   │ Listener 50    │
│ WebRTC receiver│  │ WebRTC receiver│   │ WebRTC receiver│
│ Web Audio      │  │ Web Audio      │   │ Web Audio      │
│ Delay/Gain     │  │ Delay/Gain     │   │ Delay/Gain     │
└────────────────┘  └────────────────┘   └────────────────┘
          │                   │                    │
          └───────────────────┼────────────────────┘
                              │ WSS: control/sync/telemetry
                              ▼
                 ┌────────────────────────┐
                 │  NODE API + SOCKET.IO  │
                 │ room lifecycle         │
                 │ host authorization     │
                 │ volume/mute controls   │
                 │ clock synchronization  │
                 │ sync state             │
                 └───────────┬────────────┘
                             │
                   ┌─────────┴─────────┐
                   ▼                   ▼
              PostgreSQL             Redis
              metadata              presence/state
```

## 5. Synchronization strategy

### 5.1 Constraint

WebRTC already decodes and buffers audio inside the browser before JavaScript sees the `MediaStreamTrack`. JavaScript cannot reliably take complete control of the browser's internal jitter buffer or physical output hardware. The strategy therefore aligns devices by adding controlled delay to faster clients and treating slow clients as constraints.

### 5.2 Components

- `ClockSynchronizer`: NTP-like Socket.IO timestamp exchange; robust median/trimmed filtering.
- `WebRTCStatsCollector`: periodically samples RTT, jitter, packet loss, jitter-buffer delay, concealed samples, and receiver timing fields when available.
- `NetworkEstimator`: smooths network and jitter estimates.
- `PlaybackDelayController`: derives intrinsic pipeline estimate, global target, and client extra delay.
- `DriftEstimator`: compares estimated presentation state against the common room timeline.
- `CalibrationManager`: automatic estimate + manual offset.
- `AudioPipeline`: `MediaStreamAudioSourceNode -> DelayNode -> GainNode -> destination`; `AudioWorklet` is reserved for validated timing-sensitive frame buffering, not used blindly.
- `SyncEngine`: orchestrates the above, not UI components.

### 5.3 Clock synchronization

For each ping:

```text
client send t0
server receive t1
server send t2
client receive t3

RTT    = (t3 - t0) - (t2 - t1)
offset = ((t1 - t0) + (t2 - t3)) / 2
```

Take multiple samples, reject high-RTT outliers, and use a median/robust filtered offset. Re-run periodically and after network changes/reconnects.

### 5.4 Broadcast timeline

The application server publishes sync state:

```json
{
  "serverTimestamp": 1720000000000,
  "streamId": "stream-a82",
  "broadcastStartTimestamp": 1719999998400,
  "targetPlayoutDelayMs": 280,
  "latencyMode": "BALANCED"
}
```

The SFU carries audio; Socket.IO carries the authoritative control timeline. WebRTC receiver synchronization sources and stats are sampled where available to improve the estimate of where the remote track is in its media timeline.

### 5.5 Delay model

Delays are additive, not multiplicative.

For listener `i`:

```text
estimatedIntrinsicDelay_i =
    estimatedWebRTCJitterBuffer_i
  + estimatedDecodeProcessing_i
  + audioContextBaseLatency_i
  + outputLatency_i (when exposed)
  + calibratedHardwarePipeline_i
```

Global target:

```text
globalTarget = clamp(
  robustHighPercentile(stableListenerIntrinsicDelays) + safetyMargin,
  latencyMode.min,
  latencyMode.maxGlobal
)
```

Do not let one pathological listener raise the whole room indefinitely. A device above the maximum acceptable intrinsic latency is marked `OUT_OF_SYNC` and gets its own best-effort path.

Client-controlled extra delay:

```text
extraDelay_i = clamp(
  globalTarget - estimatedIntrinsicDelay_i + manualFineTune_i,
  0,
  maxExtraDelay
)
```

The browser cannot subtract intrinsic latency. A negative manual adjustment only reduces Mad Booster's own inserted delay down to zero.

### 5.6 Drift correction

- Small drift: slowly adjust controlled delay target and, only after cross-browser validation, optionally tiny playback-rate corrections in an AudioWorklet-controlled buffer.
- Medium drift: re-center delay with hysteresis to prevent oscillation.
- Large drift or post-reconnect: fade out, rebuild/re-align pipeline, then fade in.
- Never repeatedly seek a live WebRTC `<audio>` element because it does not expose a meaningful controllable live timeline.

Initial sync quality thresholds:

- `EXCELLENT`: absolute estimated deviation <= 20 ms
- `GOOD`: 20–50 ms
- `ADJUSTING`: 50–100 ms
- `OUT_OF_SYNC`: > 100 ms

Thresholds are configuration, not promises, and must be validated in a physical device lab.

## 6. Bluetooth delay strategy

Browser JavaScript generally cannot query true Bluetooth codec + hardware buffering latency.

Use:

1. `AudioContext.baseLatency` and `outputLatency` when available.
2. WebRTC jitter/decode stats.
3. Device/browser/OS category only as a weak heuristic, never an exact model.
4. Per-device automatic calibration estimate.
5. Host manual fine tune (`-250 ms` to `+500 ms`, bounded by the fact that negative values cannot remove intrinsic latency).
6. Optional local persistence keyed by anonymous device UUID + output label where permission makes it available.

For a Bluetooth listener that is intrinsically 150 ms slower than a phone speaker, Mad Booster delays the faster devices toward the common target; it cannot make the Bluetooth hardware output earlier.

An acoustic microphone calibration mode is explicitly experimental until validated because echo cancellation, microphone clocks, room reflections, and multiple-speaker overlap can make results unreliable.

## 7. Host and listener data flow

### Host

1. `POST /api/rooms` creates room and returns public room code + one-time Host secret.
2. Host socket authenticates with room code + Host secret; server verifies hash/session.
3. Host requests a LiveKit publisher token from the API.
4. Host explicitly starts capture via user gesture.
5. Browser shows native share picker.
6. App validates that an audio track exists.
7. Audio track is published once to LiveKit as music audio.
8. Host local analyser reports level/silence/clipping.
9. Host emits `START_BROADCAST`; server records stream ID/start time and broadcasts sync state.
10. Host control events are authorization-checked server-side.

### Listener

1. Open `/join/{roomCode}` from QR/link.
2. Enter/confirm device name; anonymous UUID is created locally.
3. Join API/socket verifies room capacity and state.
4. Listener receives a subscribe-only LiveKit token.
5. User taps `Enable Speaker`; AudioContext is created/resumed.
6. Remote LiveKit audio track is routed into the Web Audio pipeline.
7. Clock sync runs, stats begin, sync controller applies target delay.
8. Listener periodically reports summarized telemetry.
9. Effective gain is `clamp(master * hostAssigned * listenerPersonal, 0, 1)`.

## 8. Typed WebSocket contracts

### Client -> Server

- `ROOM_CREATE` (REST is preferred for creation; event retained only if needed)
- `ROOM_JOIN`
- `HOST_RECONNECT`
- `LISTENER_READY`
- `AUDIO_UNLOCKED`
- `DEVICE_RENAME`
- `SET_PERSONAL_VOLUME`
- `CLOCK_PING`
- `SYNC_REPORT`
- `CALIBRATION_REPORT`
- `LEAVE_ROOM`
- Host-authorized: `START_BROADCAST`, `STOP_BROADCAST`, `SET_MASTER_VOLUME`, `SET_DEVICE_VOLUME`, `MUTE_DEVICE`, `MUTE_ALL`, `REMOVE_DEVICE`, `START_DEVICE_CALIBRATION`, `START_GLOBAL_CALIBRATION`, `SET_DEVICE_DELAY`, `SET_LATENCY_MODE`.

### Server -> Client

- `ROOM_CREATED`
- `ROOM_JOINED`
- `DEVICE_JOINED`
- `DEVICE_LEFT`
- `DEVICE_UPDATED`
- `BROADCAST_STARTED`
- `BROADCAST_STOPPED`
- `SOURCE_LOST`
- `SET_DEVICE_VOLUME`
- `SET_MASTER_VOLUME`
- `MUTE_DEVICE`
- `MUTE_ALL`
- `REMOVE_DEVICE`
- `CLOCK_PONG`
- `SYNC_STATE`
- `START_CALIBRATION`
- `CALIBRATION_UPDATED`
- `HOST_DISCONNECTED`
- `HOST_RECONNECTED`
- `ROOM_CLOSED`
- `ERROR`

Every payload is validated with shared Zod schemas. Socket role is server-assigned after join; Host-only commands additionally require the valid Host session/secret.

## 9. WebRTC flow

```text
Host getDisplayMedia()
  -> returned audio MediaStreamTrack
  -> LiveKit LocalAudioTrack / publishTrack
  -> Opus encoding
  -> ICE/STUN, TURN fallback if needed
  -> LiveKit SFU receives one publisher stream
  -> SFU forwards to each authorized listener
  -> listener RemoteAudioTrack / MediaStreamTrack
  -> Web Audio synchronization/gain graph
  -> output device
```

Music configuration goals:

- Opus stereo where negotiated/supported;
- higher music-appropriate bitrate (target around 128–192 kbps stereo for standard/high modes, constrained by browser/SDK support);
- in-band FEC enabled where negotiation permits;
- avoid microphone speech processing on system music capture;
- no server recording/egress.

Exact SDP parameters must be tested against the current LiveKit/browser stack rather than enforced by brittle SDP string rewriting.

## 10. Security model

- HTTPS/WSS required outside localhost.
- Public room code grants join permission only, never Host authorization.
- Host gets a cryptographically random secret; only its hash is stored in PostgreSQL.
- Host socket commands are verified server-side against room ownership/session.
- LiveKit tokens are generated server-side and short-lived:
  - Host: publish audio + subscribe as needed.
  - Listener: subscribe only; no publish permission.
- Room creation/join/socket/control rate limits.
- Zod validation for every external payload.
- no audio recording;
- no invasive fingerprinting;
- anonymous local device UUID only;
- logs exclude Host secret, LiveKit secret, media payloads, and full private telemetry.
- room inactivity expiry default: 4 hours.
- Host disconnect grace: 60 seconds.

## 11. Project structure

```text
mad-booster/
  apps/
    web/                 Next.js + React + PWA UI
    api/                 Fastify + Socket.IO + Prisma + Redis + LiveKit tokens
  packages/
    contracts/           shared Zod WebSocket/REST contracts
    sync-engine/         clock, drift, delay, gain, calibration algorithms
  infra/
    docker-compose.yml
    livekit.yaml
    nginx/
  docs/
    architecture.md
    browser-support.md
    device-lab-test-plan.md
    sync-test-plan.md
  scripts/
  .env.example
  README.md
```

## 12. Database schema

PostgreSQL is the durable source for room/session metadata and optional calibration persistence. Presence and fast-changing telemetry belong in Redis.

### Room

- `id UUID PK`
- `roomCode UNIQUE`
- `name`
- `hostId UUID`
- `status ENUM(CREATED, LIVE, PAUSED, CLOSED, EXPIRED)`
- `createdAt`
- `expiresAt`
- `broadcastStartedAt?`
- `masterVolume`
- `listenerLimit` (max 50)
- `currentStreamId?`
- `targetPlayoutDelayMs`
- `latencyMode`

### HostSession

- `id UUID PK`
- `roomId FK`
- `hostTokenHash`
- `createdAt`
- `expiresAt`
- `revokedAt?`

### Device

Keep only operational metadata worth persisting; volatile measurements live in Redis.

- `id UUID PK`
- `roomId FK`
- `clientDeviceId`
- `displayName`
- `role`
- `browser?`
- `os?`
- `deviceCategory?`
- `connectedAt`
- `lastSeenAt`
- `hostAssignedVolume`
- `listenerVolume`
- `muted`
- `calibrationOffsetMs`

### Calibration

- `id UUID PK`
- `deviceId FK`
- `roomId FK`
- `automaticOffsetMs`
- `manualOffsetMs`
- `effectiveOffsetMs`
- `createdAt`

## 13. Redis model

Keys use room TTL and are refreshed while active.

```text
mb:room:{roomCode}:state              HASH
mb:room:{roomCode}:devices            SET(deviceId)
mb:room:{roomCode}:device:{deviceId}  HASH volatile presence/telemetry
mb:room:{roomCode}:host               HASH socketId,lastSeen,graceDeadline
mb:room:{roomCode}:sync               HASH current sync state
mb:rate:create:{ipHash}               counters
mb:rate:join:{ipHash}                 counters
```

Default room TTL: 4 hours from last meaningful activity, bounded by product policy. No media bytes are stored in Redis.

## 14. Development phases and quality gates

1. Architecture/feasibility — architecture reviewed; unsupported promises removed.
2. Monorepo/project setup — type checks and sync-engine tests pass.
3. Room system — create/join/limit/host authorization tests pass.
4. Host capture — tested positive capture and no-audio-track error paths.
5. WebRTC broadcast — one publisher to multiple listeners through LiveKit.
6. Listener playback — user-gesture unlock + Web Audio gain/delay path.
7. Host controls — master/device volume, mute/remove with server authorization.
8. Diagnostics — stats collection and quality classification.
9. Clock synchronization — robust offset/RTT tests.
10. Playback sync engine — target delay/hysteresis/drift logic tests.
11. Calibration — auto estimates + manual fine tune.
12. Reconnection/source loss — state restore and safe fade/re-sync.
13. Cross-device manual lab.
14. 50-listener load test.
15. Production deployment and observability.

A phase must not be considered complete with failing core tests.

## 15. Risks to tight multi-device synchronization

1. Browser WebRTC jitter buffers are not uniformly controllable.
2. Physical output delay is not fully observable; Bluetooth can add large variable buffering.
3. iOS/mobile backgrounding can suspend audio or throttle JavaScript.
4. Device clocks and browser performance clocks are independent; clock sync has network error.
5. `AudioContext.outputLatency` and receiver jitter controls are not universally available.
6. WebRTC stats availability/semantics differ by browser.
7. CPU pressure, thermal throttling, power-saving, and Bluetooth codec behavior can change latency during playback.
8. Internet listeners can have asymmetric/high jitter that should not force local listeners to a huge global buffer.
9. Browser-only capture means many mobile Host scenarios and some desktop/browser combinations cannot capture external-app audio.
10. DRM/protected audio may not be capturable.
11. Acoustic synchronization below roughly tens of milliseconds across heterogeneous consumer hardware requires real-device validation; browser APIs alone cannot guarantee it.

The product should expose a confidence/sync-quality state instead of making a universal synchronization guarantee.
