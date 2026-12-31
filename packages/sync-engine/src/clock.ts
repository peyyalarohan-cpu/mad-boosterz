import { median } from './math.js';
import type { ClockSample } from './types.js';

export function calculateNtpSample(
  clientSendMs: number,
  serverReceiveMs: number,
  serverSendMs: number,
  clientReceiveMs: number,
): ClockSample {
  const rttMs = Math.max(0, (clientReceiveMs - clientSendMs) - (serverSendMs - serverReceiveMs));
  const offsetMs = ((serverReceiveMs - clientSendMs) + (serverSendMs - clientReceiveMs)) / 2;
  return { rttMs, offsetMs, measuredAtMs: clientReceiveMs };
}

export class ClockSynchronizer {
  private samples: ClockSample[] = [];
  constructor(private readonly maxSamples = 12) {}

  add(sample: ClockSample): void {
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();
  }

  estimate(): { offsetMs: number; rttMs: number; jitterMs: number; sampleCount: number } {
    if (!this.samples.length) return { offsetMs: 0, rttMs: 0, jitterMs: 0, sampleCount: 0 };
    const rtts = this.samples.map((s) => s.rttMs);
    const rttMedian = median(rtts);
    const cutoff = Math.max(rttMedian * 1.75, rttMedian + 20);
    const accepted = this.samples.filter((s) => s.rttMs <= cutoff);
    const offsets = accepted.map((s) => s.offsetMs);
    const offsetMedian = median(offsets);
    const jitterMs = median(offsets.map((v) => Math.abs(v - offsetMedian)));
    return { offsetMs: offsetMedian, rttMs: median(accepted.map((s) => s.rttMs)), jitterMs, sampleCount: accepted.length };
  }
}
