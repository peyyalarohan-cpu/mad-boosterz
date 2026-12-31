import { clamp, percentile } from './math.js';
import type { DelayPlan, LatencyMode, ListenerTimingSample } from './types.js';

export const LATENCY_PROFILES: Record<LatencyMode, { minMs: number; maxGlobalMs: number; safetyMarginMs: number; maxDeviceExtraMs: number }> = {
  ULTRA_LOW: { minMs: 100, maxGlobalMs: 250, safetyMarginMs: 25, maxDeviceExtraMs: 250 },
  BALANCED: { minMs: 250, maxGlobalMs: 500, safetyMarginMs: 40, maxDeviceExtraMs: 500 },
  HIGH_STABILITY: { minMs: 500, maxGlobalMs: 1000, safetyMarginMs: 75, maxDeviceExtraMs: 1000 },
};

export function effectiveGain(masterVolume: number, hostAssignedVolume: number, listenerPersonalVolume: number, muted = false): number {
  if (muted) return 0;
  return clamp(masterVolume * hostAssignedVolume * listenerPersonalVolume, 0, 1);
}

export function classifySync(driftMs: number): 'EXCELLENT' | 'GOOD' | 'ADJUSTING' | 'OUT_OF_SYNC' {
  const d = Math.abs(driftMs);
  if (d <= 20) return 'EXCELLENT';
  if (d <= 50) return 'GOOD';
  if (d <= 100) return 'ADJUSTING';
  return 'OUT_OF_SYNC';
}

export function createDelayPlan(
  listeners: ListenerTimingSample[],
  mode: LatencyMode,
  manualOffsets: Record<string, number> = {},
): DelayPlan {
  const profile = LATENCY_PROFILES[mode];
  const stable = listeners.filter((l) => l.stable && l.packetLossPct <= 8 && l.intrinsicDelayMs <= profile.maxGlobalMs);
  const excludedDeviceIds = listeners.filter((l) => !stable.includes(l)).map((l) => l.deviceId);

  const robustSlow = percentile(stable.map((l) => l.intrinsicDelayMs + Math.min(100, l.jitterMs * 2)), 0.9);
  const globalTargetMs = clamp(Math.ceil(robustSlow + profile.safetyMarginMs), profile.minMs, profile.maxGlobalMs);

  const extraDelayByDevice: Record<string, number> = {};
  for (const listener of listeners) {
    const manual = clamp(manualOffsets[listener.deviceId] ?? 0, -250, 500);
    extraDelayByDevice[listener.deviceId] = clamp(
      globalTargetMs - listener.intrinsicDelayMs + manual,
      0,
      profile.maxDeviceExtraMs,
    );
  }

  return { globalTargetMs, extraDelayByDevice, excludedDeviceIds };
}

export class SmoothedDelayController {
  private currentMs = 0;

  update(targetMs: number): number {
    if (this.currentMs === 0) {
      this.currentMs = targetMs;
      return this.currentMs;
    }
    const diff = targetMs - this.currentMs;
    if (Math.abs(diff) < 8) return this.currentMs;
    const maxStep = diff > 0 ? 20 : 8;
    this.currentMs += clamp(diff, -maxStep, maxStep);
    return this.currentMs;
  }

  reset(valueMs = 0): void {
    this.currentMs = valueMs;
  }
}
