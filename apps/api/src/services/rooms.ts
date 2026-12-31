import { randomInt, randomUUID } from 'node:crypto';
import { prisma, redis } from '../db.js';
import { createHostToken, hashHostToken, tokenMatches } from '../crypto.js';
import { env } from '../config.js';

const roomAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i += 1) code += roomAlphabet[randomInt(0, roomAlphabet.length)];
  return `MB-${code}`;
}

export async function createRoom(name: string, listenerLimit = 50) {
  const hostToken = createHostToken();
  const hostId = randomUUID();
  const expiresAt = new Date(Date.now() + env.ROOM_TTL_MINUTES * 60_000);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const roomCode = generateRoomCode();
    try {
      const room = await prisma.room.create({
        data: {
          roomCode,
          name,
          hostId,
          listenerLimit: Math.min(50, Math.max(1, listenerLimit)),
          expiresAt,
          hostSessions: {
            create: { hostTokenHash: hashHostToken(hostToken), expiresAt },
          },
        },
      });
      await redis.hset(`mb:room:${roomCode}:state`, { status: room.status, masterVolume: String(room.masterVolume), lastActivityAt: String(Date.now()) });
      await redis.expire(`mb:room:${roomCode}:state`, env.ROOM_TTL_MINUTES * 60);
      return { room, hostToken };
    } catch (error: any) {
      if (error?.code !== 'P2002') throw error;
    }
  }
  throw new Error('ROOM_CODE_EXHAUSTED');
}

export async function getRoom(roomCode: string) {
  return prisma.room.findUnique({ where: { roomCode } });
}

export async function assertHost(roomCode: string, hostToken: string) {
  const room = await prisma.room.findUnique({
    where: { roomCode },
    include: { hostSessions: { where: { revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, take: 3 } },
  });
  if (!room || room.status === 'CLOSED' || room.expiresAt <= new Date()) throw new Error('ROOM_NOT_ACTIVE');
  const valid = room.hostSessions.some((session) => tokenMatches(hostToken, session.hostTokenHash));
  if (!valid) throw new Error('HOST_UNAUTHORIZED');
  return room;
}

export async function joinListener(input: {
  roomCode: string;
  clientDeviceId: string;
  displayName: string;
  browser?: string;
  os?: string;
  deviceCategory?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const room = await tx.room.findUnique({ where: { roomCode: input.roomCode } });
    if (!room || room.status === 'CLOSED' || room.expiresAt <= new Date()) throw new Error('ROOM_EXPIRED');
    const device = await tx.device.upsert({
      where: { roomId_clientDeviceId: { roomId: room.id, clientDeviceId: input.clientDeviceId } },
      create: {
        roomId: room.id,
        clientDeviceId: input.clientDeviceId,
        displayName: input.displayName,
        browser: input.browser,
        os: input.os,
        deviceCategory: input.deviceCategory,
      },
      update: {
        displayName: input.displayName,
        browser: input.browser,
        os: input.os,
        deviceCategory: input.deviceCategory,
        lastSeenAt: new Date(),
      },
    });
    return { room, device };
  });
}

export async function reserveListenerSlot(roomCode: string, clientDeviceId: string, limit: number): Promise<boolean> {
  const key = `mb:room:${roomCode}:clients`;
  const script = `
    if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 1 then
      return 1
    end
    if redis.call('SCARD', KEYS[1]) >= tonumber(ARGV[2]) then
      return 0
    end
    redis.call('SADD', KEYS[1], ARGV[1])
    redis.call('EXPIRE', KEYS[1], ARGV[3])
    return 1
  `;
  const result = await redis.eval(script, 1, key, clientDeviceId, String(limit), String(env.ROOM_TTL_MINUTES * 60));
  return Number(result) === 1;
}

export async function releaseListenerSlot(roomCode: string, clientDeviceId: string): Promise<void> {
  await redis.srem(`mb:room:${roomCode}:clients`, clientDeviceId);
}

export async function touchRoomActivity(roomCode: string): Promise<void> {
  const now = Date.now();
  const key = `mb:room:${roomCode}:state`;
  await redis.hset(key, 'lastActivityAt', String(now));
  await redis.expire(key, env.ROOM_TTL_MINUTES * 60 + 300);
  const shouldPersist = await redis.set(`mb:room:${roomCode}:dbtouch`, '1', 'EX', 300, 'NX');
  if (shouldPersist) {
    await prisma.room.updateMany({
      where: { roomCode, status: { notIn: ['CLOSED', 'EXPIRED'] } },
      data: { expiresAt: new Date(now + env.ROOM_TTL_MINUTES * 60_000) },
    });
  }
}

export async function setMasterVolume(roomCode: string, volume: number) {
  const room = await prisma.room.update({ where: { roomCode }, data: { masterVolume: volume } });
  await redis.hset(`mb:room:${roomCode}:state`, 'masterVolume', String(volume));
  return room;
}

export async function setDeviceVolume(roomCode: string, deviceId: string, volume: number) {
  const room = await prisma.room.findUniqueOrThrow({ where: { roomCode } });
  return prisma.device.update({ where: { id: deviceId, roomId: room.id }, data: { hostAssignedVolume: volume } });
}
