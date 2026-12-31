export function classifyNetwork(rttMs: number, jitterMs: number, packetLossPct: number, recentReconnects = 0): 'EXCELLENT' | 'GOOD' | 'WEAK' | 'UNSTABLE' {
  if (recentReconnects >= 2 || packetLossPct >= 8 || jitterMs >= 60 || rttMs >= 500) return 'UNSTABLE';
  if (packetLossPct >= 3 || jitterMs >= 30 || rttMs >= 250) return 'WEAK';
  if (packetLossPct >= 1 || jitterMs >= 15 || rttMs >= 120) return 'GOOD';
  return 'EXCELLENT';
}
