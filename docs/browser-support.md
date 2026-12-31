# Browser support policy

Mad Booster uses capability detection, not a static allow/deny browser list.

## Host capture

`getDisplayMedia()` is requested only from an explicit Host gesture. The browser decides which surfaces and audio sources to expose. `audio: true`, `systemAudio: 'include'`, or `windowAudio` do not guarantee an audio track. The app checks `stream.getAudioTracks()` after every selection.

Primary Host recommendation: current Chrome or Edge on a desktop OS, especially when sharing a browser tab that contains the audio. System/window audio availability varies by OS/browser version.

Firefox must be treated as potentially returning no screen-capture audio. Safari and mobile browsers must also be treated capability-first; they are not advertised as universal external-app capture platforms.

## Listener playback

Requirements:

- WebRTC
- AudioContext/Web Audio
- explicit user gesture to start/resume audio

Optional capabilities:

- AudioWorklet
- `AudioContext.outputLatency`
- receiver jitter-buffer target controls
- `AudioContext.setSinkId()` or media-element `setSinkId()`
- Screen Wake Lock

Unsupported optional capabilities only remove enhancements; they do not block basic listening.

## Output routing

Mad Booster controls in-app gain. Physical system volume remains user-controlled. Output-device selection is shown only when a supported API exists and permission is available.

## Backgrounding

The app watches `visibilitychange`, `AudioContext.state`, WebRTC connection state, and socket state. It cannot override OS/browser power policies. A suspended listener is prompted to return and tap Resume Speaker.
