import type { Server } from 'socket.io';
import { createDelayPlan, type LatencyMode } from '@mad-booster/sync-engine';
import { prisma, redis } from '../db.js';

export async function maybeRecomputeSyncTarget(io: Server, roomCode: string): Promise<void> {
  const throttleKey = `mb:room:${roomCode}:sync:recompute`;
  const acquired = await redis.set(throttleKey, '1', 'EX', 3, 'NX');
  if (!acquired) return;

  const room = await prisma.room.findUnique({ where: { roomCode } });
  if (!room || room.status === 'CLOSED' || room.status === 'EXPIRED') return;

  const deviceIds = await redis.smembers(`mb:room:${roomCode}:devices`);
  const samples = [] as Array<{ deviceId: string; intrinsicDelayMs: number; jitterMs: number; packetLossPct: number; stable: boolean }>;
  for (const deviceId of deviceIds) {
    const data = await redis.hgetall(`mb:room:${roomCode}:device:${deviceId}`);
    const bufferMs = Number(data.bufferMs || 0);
    const outputMs = Number(data.estimatedOutputDelayMs || 0);
    const jitterMs = Number(data.jitterMs || 0);
    const packetLossPct = Number(data.packetLossPct || 0);
    const lastSeenAt = Number(data.lastSeenAt || 0);
    samples.push({
      deviceId,
      intrinsicDelayMs: Math.max(0, bufferMs + outputMs),
      jitterMs: Math.max(0, jitterMs),
      packetLossPct: Math.max(0, packetLossPct),
      stable: Date.now() - lastSeenAt < 15_000 && packetLossPct < 8 && jitterMs < 60,
    });
  }
  if (!samples.length) return;

  const plan = createDelayPlan(samples, room.latencyMode as LatencyMode);
  const previous = room.targetPlayoutDelayMs;
  // Server-level hysteresis: increase faster than decrease to protect against underruns.
  const delta = plan.globalTargetMs - previous;
  const next = Math.round(previous + Math.max(-15, Math.min(35, delta)));
  if (Math.abs(next - previous) < 5) return;

  await prisma.room.update({ where: { id: room.id }, data: { targetPlayoutDelayMs: next } });
  io.to(roomCode).emit('SYNC_STATE', {
    serverTimestamp: Date.now(),
    streamId: room.currentStreamId,
    broadcastStartTimestamp: room.broadcastStartedAt?.getTime() ?? null,
    targetPlayoutDelayMs: next,
    latencyMode: room.latencyMode,
  });
}
