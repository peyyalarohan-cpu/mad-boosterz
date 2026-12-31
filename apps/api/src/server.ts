import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { z } from 'zod';
import { env } from './config.js';
import { prisma, redis } from './db.js';
import { createRoom, assertHost, getRoom } from './services/rooms.js';
import { createLiveKitToken } from './services/livekit.js';
import { installSocketHandlers } from './socket/index.js';
import { activeRooms, metricsContentType, metricsText } from './metrics.js';

const app = Fastify({ logger: { redact: ['req.headers.authorization', 'body.hostToken'] } });
await app.register(cors, { origin: env.WEB_ORIGIN, credentials: true });
await app.register(helmet, { contentSecurityPolicy: false });
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });

app.get('/metrics', async (_request, reply) => {
  reply.header('content-type', metricsContentType);
  return metricsText();
});

app.get('/health', async () => {
  await prisma.$queryRaw`SELECT 1`;
  await redis.ping();
  return { ok: true, service: 'mad-booster-api' };
});

app.post('/api/rooms', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (request, reply) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(80), listenerLimit: z.number().int().min(1).max(50).default(50) }).safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' });
  const { room, hostToken } = await createRoom(parsed.data.name, parsed.data.listenerLimit);
  const livekitToken = await createLiveKitToken({ roomCode: room.roomCode, identity: `host-${room.hostId}`, name: `${room.name} Host`, role: 'HOST' });
  return reply.code(201).send({
    room: { roomCode: room.roomCode, name: room.name, listenerLimit: room.listenerLimit, expiresAt: room.expiresAt.toISOString() },
    hostToken,
    livekitToken,
    joinUrl: `${env.PUBLIC_WEB_URL}/join/${room.roomCode}`,
    livekitUrl: env.LIVEKIT_URL,
  });
});

app.get('/api/rooms/:roomCode', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
  const params = z.object({ roomCode: z.string().regex(/^MB-[A-Z0-9]{4}$/) }).safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: 'INVALID_ROOM_CODE' });
  const room = await getRoom(params.data.roomCode);
  if (!room || room.status === 'CLOSED' || room.expiresAt <= new Date()) return reply.code(404).send({ error: 'ROOM_NOT_FOUND' });
  return { roomCode: room.roomCode, name: room.name, status: room.status, listenerLimit: room.listenerLimit, masterVolume: room.masterVolume };
});

app.post('/api/rooms/:roomCode/host-token', async (request, reply) => {
  const params = z.object({ roomCode: z.string() }).parse(request.params);
  const body = z.object({ hostToken: z.string().min(32) }).safeParse(request.body);
  if (!body.success) return reply.code(401).send({ error: 'HOST_UNAUTHORIZED' });
  try {
    const room = await assertHost(params.roomCode, body.data.hostToken);
    const token = await createLiveKitToken({ roomCode: room.roomCode, identity: `host-${room.hostId}`, name: `${room.name} Host`, role: 'HOST' });
    return { token, livekitUrl: env.LIVEKIT_URL };
  } catch {
    return reply.code(401).send({ error: 'HOST_UNAUTHORIZED' });
  }
});

const io = new SocketIOServer(app.server, {
  cors: { origin: env.WEB_ORIGIN, credentials: true },
  transports: ['websocket', 'polling'],
  pingInterval: 20_000,
  pingTimeout: 15_000,
  maxHttpBufferSize: 64 * 1024,
});
const redisSub = redis.duplicate();
io.adapter(createAdapter(redis, redisSub));
installSocketHandlers(io);


const expiryTimer = setInterval(async () => {
  activeRooms.set(await prisma.room.count({ where: { status: { in: ['CREATED', 'LIVE', 'PAUSED'] }, expiresAt: { gt: new Date() } } }));
  const expired = await prisma.room.findMany({ where: { expiresAt: { lte: new Date() }, status: { notIn: ['CLOSED', 'EXPIRED'] } }, select: { id: true, roomCode: true } });
  for (const room of expired) {
    const lastActivityAt = Number(await redis.hget(`mb:room:${room.roomCode}:state`, 'lastActivityAt') || 0);
    const inactivityMs = env.ROOM_TTL_MINUTES * 60_000;
    if (lastActivityAt && Date.now() - lastActivityAt < inactivityMs) {
      await prisma.room.update({ where: { id: room.id }, data: { expiresAt: new Date(lastActivityAt + inactivityMs) } });
      continue;
    }
    await prisma.room.update({ where: { id: room.id }, data: { status: 'EXPIRED', currentStreamId: null } });
    io.to(room.roomCode).emit('ROOM_CLOSED', { reason: 'This Mad Booster room expired after inactivity.' });
  }
}, 60_000);
expiryTimer.unref();

const shutdown = async () => {
  clearInterval(expiryTimer);
  io.close();
  await app.close();
  await prisma.$disconnect();
  redisSub.disconnect();
  redis.disconnect();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: env.PORT, host: '0.0.0.0' });
