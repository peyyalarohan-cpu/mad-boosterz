# Real-device lab plan

Minimum matrix:

- Windows + Chrome
- Windows + Edge
- macOS + Chrome
- macOS + Safari
- iPhone + Safari
- Android + Chrome
- Android + Bluetooth speaker/headphones
- iPhone + Bluetooth speaker/headphones
- same Wi-Fi
- different Wi-Fi
- mobile network
- mixed phone/tablet/laptop group

For every combination record:

- Host capture source offered / actual returned audio track
- startup time
- audible quality
- RTT/jitter/packet loss
- browser jitter-buffer delay if exposed
- AudioContext base/output latency if exposed
- automatic estimated pipeline delay
- manual calibration value
- measured acoustic offset against reference
- reconnect behavior
- background/foreground recovery

No browser/OS combination is marked supported for Host external-app capture until verified with an actual returned audio track.
