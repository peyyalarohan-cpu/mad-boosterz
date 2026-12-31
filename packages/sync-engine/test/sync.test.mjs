import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ClockSynchronizer,
  calculateNtpSample,
  classifyNetwork,
  classifySync,
  createDelayPlan,
  effectiveGain,
  SmoothedDelayController,
} from '../dist/index.js';

test('NTP sample calculates RTT and server offset', () => {
  const sample = calculateNtpSample(1000, 1015, 1017, 1032);
  assert.equal(sample.rttMs, 30);
  assert.equal(sample.offsetMs, 0);
});

test('clock synchronizer rejects high-RTT outlier', () => {
  const sync = new ClockSynchronizer();
  sync.add({ rttMs: 20, offsetMs: 7, measuredAtMs: 1 });
  sync.add({ rttMs: 24, offsetMs: 8, measuredAtMs: 2 });
  sync.add({ rttMs: 22, offsetMs: 9, measuredAtMs: 3 });
  sync.add({ rttMs: 400, offsetMs: 80, measuredAtMs: 4 });
  const estimate = sync.estimate();
  assert.equal(estimate.offsetMs, 8);
  assert.equal(estimate.sampleCount, 3);
});

test('effective gain is multiplicative and clamped', () => {
  assert.ok(Math.abs(effectiveGain(0.8, 0.75, 0.9) - 0.54) < 1e-12);
  assert.equal(effectiveGain(1, 1, 1, true), 0);
  assert.equal(effectiveGain(2, 2, 2), 1);
});

test('sync quality thresholds', () => {
  assert.equal(classifySync(20), 'EXCELLENT');
  assert.equal(classifySync(21), 'GOOD');
  assert.equal(classifySync(-70), 'ADJUSTING');
  assert.equal(classifySync(101), 'OUT_OF_SYNC');
});

test('delay plan delays fast listeners and excludes pathological listener from global target', () => {
  const plan = createDelayPlan([
    { deviceId: 'fast', intrinsicDelayMs: 90, jitterMs: 4, packetLossPct: 0, stable: true },
    { deviceId: 'slow', intrinsicDelayMs: 240, jitterMs: 5, packetLossPct: 0, stable: true },
    { deviceId: 'bad', intrinsicDelayMs: 900, jitterMs: 100, packetLossPct: 12, stable: false },
  ], 'BALANCED');
  assert.equal(plan.globalTargetMs, 290);
  assert.equal(plan.extraDelayByDevice.fast, 200);
  assert.equal(plan.extraDelayByDevice.slow, 50);
  assert.ok(plan.excludedDeviceIds.includes('bad'));
});

test('manual negative delay cannot make controlled delay negative', () => {
  const plan = createDelayPlan([
    { deviceId: 'a', intrinsicDelayMs: 300, jitterMs: 0, packetLossPct: 0, stable: true },
  ], 'BALANCED', { a: -250 });
  assert.equal(plan.extraDelayByDevice.a, 0);
});

test('delay controller uses asymmetric hysteresis', () => {
  const c = new SmoothedDelayController();
  assert.equal(c.update(300), 300);
  assert.equal(c.update(400), 320);
  assert.equal(c.update(200), 312);
});

test('network classification', () => {
  assert.equal(classifyNetwork(30, 4, 0.2), 'EXCELLENT');
  assert.equal(classifyNetwork(150, 10, 0.3), 'GOOD');
  assert.equal(classifyNetwork(260, 25, 2), 'WEAK');
  assert.equal(classifyNetwork(50, 2, 0, 3), 'UNSTABLE');
});
