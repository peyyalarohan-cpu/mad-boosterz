export type SyncQuality = 'EXCELLENT' | 'GOOD' | 'ADJUSTING' | 'OUT_OF_SYNC';
export type LatencyMode = 'ULTRA_LOW' | 'BALANCED' | 'HIGH_STABILITY';

export interface ClockSample {
  rttMs: number;
  offsetMs: number;
  measuredAtMs: number;
}

export interface ListenerTimingSample {
  deviceId: string;
  intrinsicDelayMs: number;
  jitterMs: number;
  packetLossPct: number;
  stable: boolean;
}

export interface DelayPlan {
  globalTargetMs: number;
  extraDelayByDevice: Record<string, number>;
  excludedDeviceIds: string[];
}
