import type { Server, Socket } from 'socket.io';
import { ClientEventSchemas } from '@mad-booster/contracts';
import { prisma, redis } from '../db.js';
import { assertHost, getRoom, joinListener, releaseListenerSlot, reserveListenerSlot, setDeviceVolume, setMasterVolume, touchRoomActivity } from '../services/rooms.js';
import { createLiveKitToken } from '../services/livekit.js';
import { env } from '../config.js';
import { maybeRecomputeSyncTarget } from '../services/syncCoordinator.js';
import { listenerPacketLoss, listenerRtt, reconnects, roomFailures, socketConnections } from '../metrics.js';

type SocketRole = 'HOST' | 'LISTENER' | undefined;

type SocketData = {
  role: SocketRole;
  roomCode?: string;
  deviceId?: string;
  clientDeviceId?: string;
};

function emitError(socket: Socket<any, any, any, SocketData>, code: string, message: string) {
  socket.emit('ERROR', { code, message });
}

function parseOrError<T>(socket: Socket<any, any, any, SocketData>, schema: { safeParse: (v: unknown) => any }, payload: unknown): T | null {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    emitError(socket, 'INVALID_EVENT', parsed.error.issues?.[0]?.message ?? 'Invalid event payload');
    return null;
  }
  return parsed.data as T;
}

async function requireHost(socket: Socket<any, any, any, SocketData>, roomCode: string, hostToken: string) {
  try {
    const room = await assertHost(roomCode, hostToken);
    socket.data.role = 'HOST';
    socket.data.roomCode = roomCode;
    await touchRoomActivity(roomCode);
    return room;
  } catch {
    emitError(socket, 'HOST_UNAUTHORIZED', 'Host authorization failed.');
    return null;
  }
}

export function installSocketHandlers(io: Server<any, any, any, SocketData>) {
  io.on('connection', (socket) => {
    socketConnections.inc();
    let eventWindowStarted = Date.now();
    let eventCount = 0;
    socket.use((event, next) => {
      const now = Date.now();
      if (now - eventWindowStarted > 10_000) { eventWindowStarted = now; eventCount = 0; }
      eventCount += 1;
      if (eventCount > 120) return next(new Error('RATE_LIMITED'));
      next();
    });
    socket.on('ROOM_JOIN', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.ROOM_JOIN, raw);
      if (!payload) return;
      let reserved = false;
      try {
        const candidateRoom = await getRoom(payload.roomCode);
        if (!candidateRoom || candidateRoom.status === 'CLOSED' || candidateRoom.expiresAt <= new Date()) throw new Error('ROOM_EXPIRED');
        reserved = await reserveListenerSlot(payload.roomCode, payload.clientDeviceId, candidateRoom.listenerLimit);
        if (!reserved) throw new Error('ROOM_FULL');
        const { room, device } = await joinListener(payload);
        await touchRoomActivity(room.roomCode);
        const livekitToken = await createLiveKitToken({ roomCode: room.roomCode, identity: device.id, name: device.displayName, role: 'LISTENER' });
        socket.data = { role: 'LISTENER', roomCode: room.roomCode, deviceId: device.id, clientDeviceId: payload.clientDeviceId };
        await socket.join(room.roomCode);
        await redis.sadd(`mb:room:${room.roomCode}:devices`, device.id);
        await redis.hset(`mb:room:${room.roomCode}:device:${device.id}`, {
          socketId: socket.id,
          lastSeenAt: String(Date.now()),
          audioUnlocked: 'false',
        });
        await redis.expire(`mb:room:${room.roomCode}:device:${device.id}`, env.ROOM_TTL_MINUTES * 60);
        socket.emit('ROOM_JOINED', {
          room: {
            roomCode: room.roomCode,
            name: room.name,
            status: room.status,
            masterVolume: room.masterVolume,
            listenerLimit: room.listenerLimit,
            connectedListeners: await redis.scard(`mb:room:${room.roomCode}:clients`),
            currentStreamId: room.currentStreamId,
            targetPlayoutDelayMs: room.targetPlayoutDelayMs,
            latencyMode: room.latencyMode,
            broadcastStartedAt: room.broadcastStartedAt?.toISOString() ?? null,
          },
          device: {
            id: device.id,
            displayName: device.displayName,
            browser: device.browser ?? undefined,
            os: device.os ?? undefined,
            deviceCategory: device.deviceCategory ?? undefined,
            audioUnlocked: false,
            hostAssignedVolume: device.hostAssignedVolume,
            listenerVolume: device.listenerVolume,
            muted: device.muted,
            calibrationOffset: device.calibrationOffsetMs,
          },
          livekitToken,
        });
        socket.to(room.roomCode).emit('DEVICE_JOINED', {
          id: device.id,
          displayName: device.displayName,
          browser: device.browser ?? undefined,
          os: device.os ?? undefined,
          deviceCategory: device.deviceCategory ?? undefined,
          audioUnlocked: false,
          hostAssignedVolume: device.hostAssignedVolume,
          listenerVolume: device.listenerVolume,
          muted: device.muted,
          calibrationOffset: device.calibrationOffsetMs,
        });
      } catch (error: any) {
        if (reserved && payload?.clientDeviceId) await releaseListenerSlot(payload.roomCode, payload.clientDeviceId);
        const code = error?.message === 'ROOM_FULL' ? 'ROOM_FULL' : error?.message === 'ROOM_EXPIRED' ? 'ROOM_EXPIRED' : 'JOIN_FAILED';
        roomFailures.inc({ code });
        emitError(socket, code, code === 'ROOM_FULL' ? 'This Mad Booster room has reached its 50-device limit.' : 'Unable to join this room.');
      }
    });

    socket.on('HOST_RECONNECT', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.HOST_RECONNECT, raw);
      if (!payload) return;
      const room = await requireHost(socket, payload.roomCode, payload.hostToken);
      if (!room) return;
      await socket.join(room.roomCode);
      await redis.hset(`mb:room:${room.roomCode}:host`, { socketId: socket.id, lastSeenAt: String(Date.now()), graceDeadline: '' });
      io.to(room.roomCode).emit('HOST_RECONNECTED', {});
    });

    socket.on('AUDIO_UNLOCKED', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.AUDIO_UNLOCKED, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      await redis.hset(`mb:room:${payload.roomCode}:device:${payload.deviceId}`, 'audioUnlocked', 'true');
      io.to(payload.roomCode).emit('DEVICE_UPDATED', { id: payload.deviceId, audioUnlocked: true });
    });

    socket.on('CLOCK_PING', (raw: unknown) => {
      const receiveMs = Date.now();
      const payload = parseOrError<any>(socket, ClientEventSchemas.CLOCK_PING, raw);
      if (!payload) return;
      socket.emit('CLOCK_PONG', {
        nonce: payload.nonce,
        clientSendMs: payload.clientSendMs,
        serverReceiveMs: receiveMs,
        serverSendMs: Date.now(),
      });
    });

    socket.on('SYNC_REPORT', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SYNC_REPORT, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      await touchRoomActivity(payload.roomCode);
      if (typeof payload.rttMs === 'number') listenerRtt.observe(payload.rttMs);
      if (typeof payload.packetLossPct === 'number') listenerPacketLoss.observe(payload.packetLossPct);
      const key = `mb:room:${payload.roomCode}:device:${payload.deviceId}`;
      await redis.hset(key, {
        lastSeenAt: String(Date.now()),
        rttMs: String(payload.rttMs ?? ''),
        jitterMs: String(payload.jitterMs ?? ''),
        packetLossPct: String(payload.packetLossPct ?? ''),
        clockOffsetMs: String(payload.clockOffsetMs ?? ''),
        bufferMs: String(payload.bufferMs ?? ''),
        estimatedOutputDelayMs: String(payload.estimatedOutputDelayMs ?? ''),
        measuredDriftMs: String(payload.measuredDriftMs ?? ''),
        syncQuality: payload.syncQuality,
      });
      socket.to(payload.roomCode).emit('DEVICE_UPDATED', {
        id: payload.deviceId,
        networkRTT: payload.rttMs,
        networkJitter: payload.jitterMs,
        packetLoss: payload.packetLossPct,
        clockOffset: payload.clockOffsetMs,
        estimatedOutputDelay: payload.estimatedOutputDelayMs,
        syncDrift: payload.measuredDriftMs,
        syncQuality: payload.syncQuality,
      });
      await maybeRecomputeSyncTarget(io, payload.roomCode);
    });

    socket.on('SET_PERSONAL_VOLUME', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SET_PERSONAL_VOLUME, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      const device = await prisma.device.update({ where: { id: payload.deviceId }, data: { listenerVolume: payload.volume } });
      io.to(payload.roomCode).emit('DEVICE_UPDATED', { id: device.id, listenerVolume: device.listenerVolume });
    });


    socket.on('DEVICE_RENAME', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.DEVICE_RENAME, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      const device = await prisma.device.update({ where: { id: payload.deviceId }, data: { displayName: payload.displayName, lastSeenAt: new Date() } });
      io.to(payload.roomCode).emit('DEVICE_UPDATED', { id: device.id, displayName: device.displayName });
    });

    socket.on('LISTENER_READY', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.LISTENER_READY, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      await redis.hset(`mb:room:${payload.roomCode}:device:${payload.deviceId}`, 'lastSeenAt', String(Date.now()));
    });

    socket.on('CALIBRATION_REPORT', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.CALIBRATION_REPORT, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      const room = await prisma.room.findUniqueOrThrow({ where: { roomCode: payload.roomCode } });
      await prisma.calibration.create({ data: {
        roomId: room.id,
        deviceId: payload.deviceId,
        automaticOffsetMs: payload.automaticOffsetMs,
        manualOffsetMs: payload.manualOffsetMs,
        effectiveOffsetMs: payload.effectiveOffsetMs,
      }});
      await prisma.device.update({ where: { id: payload.deviceId }, data: { calibrationOffsetMs: payload.effectiveOffsetMs } });
      io.to(payload.roomCode).emit('CALIBRATION_UPDATED', { deviceId: payload.deviceId, effectiveOffsetMs: payload.effectiveOffsetMs });
    });

    socket.on('LEAVE_ROOM', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.LEAVE_ROOM, raw);
      if (!payload || socket.data.deviceId !== payload.deviceId) return;
      await redis.srem(`mb:room:${payload.roomCode}:devices`, payload.deviceId);
      if (socket.data.clientDeviceId) await releaseListenerSlot(payload.roomCode, socket.data.clientDeviceId);
      socket.leave(payload.roomCode);
      io.to(payload.roomCode).emit('DEVICE_LEFT', { deviceId: payload.deviceId });
    });

    socket.on('START_BROADCAST', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.START_BROADCAST, raw);
      if (!payload) return;
      const room = await requireHost(socket, payload.roomCode, payload.hostToken);
      if (!room) return;
      const broadcastStartedAt = new Date();
      await prisma.room.update({ where: { id: room.id }, data: { status: 'LIVE', currentStreamId: payload.streamId, broadcastStartedAt } });
      io.to(room.roomCode).emit('BROADCAST_STARTED', { streamId: payload.streamId, broadcastStartTimestamp: broadcastStartedAt.getTime() });
      io.to(room.roomCode).emit('SYNC_STATE', {
        serverTimestamp: Date.now(),
        streamId: payload.streamId,
        broadcastStartTimestamp: broadcastStartedAt.getTime(),
        targetPlayoutDelayMs: room.targetPlayoutDelayMs,
        latencyMode: room.latencyMode,
      });
    });

    socket.on('STOP_BROADCAST', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.STOP_BROADCAST, raw);
      if (!payload) return;
      const room = await requireHost(socket, payload.roomCode, payload.hostToken);
      if (!room) return;
      await prisma.room.update({ where: { id: room.id }, data: { status: 'PAUSED', currentStreamId: null } });
      io.to(room.roomCode).emit('BROADCAST_STOPPED', { reason: 'Host stopped the broadcast.' });
    });

    socket.on('SOURCE_LOST', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SOURCE_LOST, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      io.to(payload.roomCode).emit('SOURCE_LOST', {});
    });

    socket.on('SET_MASTER_VOLUME', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SET_MASTER_VOLUME, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      await setMasterVolume(payload.roomCode, payload.volume);
      io.to(payload.roomCode).emit('SET_MASTER_VOLUME', { volume: payload.volume });
    });

    socket.on('SET_DEVICE_VOLUME', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SET_DEVICE_VOLUME, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      await setDeviceVolume(payload.roomCode, payload.deviceId, payload.volume);
      io.to(payload.roomCode).emit('SET_DEVICE_VOLUME', { deviceId: payload.deviceId, volume: payload.volume });
    });

    socket.on('MUTE_DEVICE', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.MUTE_DEVICE, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      await prisma.device.update({ where: { id: payload.deviceId }, data: { muted: payload.muted } });
      io.to(payload.roomCode).emit('MUTE_DEVICE', { deviceId: payload.deviceId, muted: payload.muted });
    });

    socket.on('MUTE_ALL', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.MUTE_ALL, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      const room = await prisma.room.findUniqueOrThrow({ where: { roomCode: payload.roomCode } });
      await prisma.device.updateMany({ where: { roomId: room.id, role: 'LISTENER' }, data: { muted: payload.muted } });
      io.to(payload.roomCode).emit('MUTE_ALL', { muted: payload.muted });
    });

    socket.on('REMOVE_DEVICE', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.REMOVE_DEVICE, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      io.to(payload.roomCode).emit('REMOVE_DEVICE', { deviceId: payload.deviceId, reason: 'Removed by Host.' });
      const socketId = await redis.hget(`mb:room:${payload.roomCode}:device:${payload.deviceId}`, 'socketId');
      if (socketId) io.sockets.sockets.get(socketId)?.disconnect(true);
    });


    socket.on('START_DEVICE_CALIBRATION', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.START_DEVICE_CALIBRATION, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      io.to(payload.roomCode).emit('START_CALIBRATION', { deviceId: payload.deviceId });
    });

    socket.on('START_GLOBAL_CALIBRATION', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.START_GLOBAL_CALIBRATION, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      io.to(payload.roomCode).emit('START_CALIBRATION', {});
    });

    socket.on('SET_DEVICE_DELAY', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SET_DEVICE_DELAY, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      await prisma.device.update({ where: { id: payload.deviceId }, data: { calibrationOffsetMs: payload.delayMs } });
      io.to(payload.roomCode).emit('CALIBRATION_UPDATED', { deviceId: payload.deviceId, effectiveOffsetMs: payload.delayMs });
    });

    socket.on('SET_LATENCY_MODE', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.SET_LATENCY_MODE, raw);
      if (!payload || !(await requireHost(socket, payload.roomCode, payload.hostToken))) return;
      const defaultDelay = payload.mode === 'ULTRA_LOW' ? 180 : payload.mode === 'HIGH_STABILITY' ? 650 : 320;
      const room = await prisma.room.update({ where: { roomCode: payload.roomCode }, data: { latencyMode: payload.mode, targetPlayoutDelayMs: defaultDelay } });
      io.to(payload.roomCode).emit('SYNC_STATE', {
        serverTimestamp: Date.now(),
        streamId: room.currentStreamId,
        broadcastStartTimestamp: room.broadcastStartedAt?.getTime() ?? null,
        targetPlayoutDelayMs: room.targetPlayoutDelayMs,
        latencyMode: room.latencyMode,
      });
    });


    socket.on('CLOSE_ROOM', async (raw: unknown) => {
      const payload = parseOrError<any>(socket, ClientEventSchemas.CLOSE_ROOM, raw);
      const room = payload ? await requireHost(socket, payload.roomCode, payload.hostToken) : null;
      if (!payload || !room) return;
      await prisma.room.update({ where: { id: room.id }, data: { status: 'CLOSED', currentStreamId: null } });
      io.to(payload.roomCode).emit('ROOM_CLOSED', { reason: 'The Host closed this Mad Booster room.' });
      await redis.del(`mb:room:${payload.roomCode}:state`, `mb:room:${payload.roomCode}:sync`, `mb:room:${payload.roomCode}:host`);
      const deviceIds = await redis.smembers(`mb:room:${payload.roomCode}:devices`);
      if (deviceIds.length) await redis.del(...deviceIds.map((id) => `mb:room:${payload.roomCode}:device:${id}`));
      await redis.del(`mb:room:${payload.roomCode}:devices`);
    });

    socket.on('disconnect', async () => {
      const { roomCode, deviceId, clientDeviceId, role } = socket.data;
      if (!roomCode) return;
      socketConnections.dec();
      if (role === 'HOST') {
        const graceMs = env.HOST_GRACE_SECONDS * 1000;
        const disconnectedSocketId = socket.id;
        reconnects.inc();
        io.to(roomCode).emit('HOST_DISCONNECTED', { gracePeriodMs: graceMs });
        await redis.hset(`mb:room:${roomCode}:host`, { socketId: disconnectedSocketId, lastSeenAt: String(Date.now()), graceDeadline: String(Date.now() + graceMs) });
        setTimeout(async () => {
          const currentSocketId = await redis.hget(`mb:room:${roomCode}:host`, 'socketId');
          const deadline = Number(await redis.hget(`mb:room:${roomCode}:host`, 'graceDeadline') || 0);
          if (currentSocketId !== disconnectedSocketId || !deadline || Date.now() < deadline) return;
          const room = await prisma.room.findUnique({ where: { roomCode } });
          if (!room || room.status === 'CLOSED' || room.status === 'EXPIRED') return;
          await prisma.room.update({ where: { id: room.id }, data: { status: 'PAUSED', currentStreamId: null } });
          io.to(roomCode).emit('BROADCAST_STOPPED', { reason: 'Host did not reconnect within the grace period.' });
        }, graceMs + 250).unref();
      } else if (deviceId) {
        await redis.srem(`mb:room:${roomCode}:devices`, deviceId);
        if (clientDeviceId) await releaseListenerSlot(roomCode, clientDeviceId);
        io.to(roomCode).emit('DEVICE_LEFT', { deviceId });
      }
    });
  });
}
