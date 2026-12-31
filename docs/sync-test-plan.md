# Acoustic synchronization validation

Use an external recorder/microphone positioned approximately equidistant from test devices.

1. Mad Booster broadcasts a deterministic calibration pulse sequence (for test content that is legally controlled by the tester).
2. Record all physical outputs simultaneously on the external recorder.
3. Detect pulse peaks in the recording.
4. Measure inter-device peak offsets before compensation.
5. Run automatic estimation and apply Mad Booster delay.
6. Record again.
7. Apply manual calibration where needed.
8. Record a third time.
9. Compare median and 95th-percentile inter-device offset.

Run at least:

- 5 devices, internal speakers, same Wi-Fi
- 10 mixed devices, same Wi-Fi
- Bluetooth + non-Bluetooth mix
- one Internet listener plus local listeners
- induced jitter / packet loss

Track both synchronization quality and total end-to-end latency. A change that improves alignment by adding excessive latency is not automatically a win.
