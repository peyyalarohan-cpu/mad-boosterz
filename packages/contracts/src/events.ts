import { z } from 'zod';
import {
  DeviceSummarySchema,
  LatencyModeSchema,
  RoomSnapshotSchema,
  SyncQualitySchema,
} from './models.js';

const RoomCode = z.string().regex(/^MB-[A-Z0-9]{4}$/);
const Volume = z.number().min(0).max(1);
const DeviceId = z.string().uuid();

export const ClientEventSchemas = {
  ROOM_JOIN: z.object({
    roomCode: RoomCode,
    clientDeviceId: z.string().uuid(),
    displayName: z.string().min(1).max(60),
    browser: z.string().max(80).optional(),
    os: z.string().max(80).optional(),
    deviceCategory: z.string().max(40).optional(),
  }),
  HOST_RECONNECT: z.object({ roomCode: RoomCode, hostToken: z.string().min(32) }),
  LISTENER_READY: z.object({ roomCode: RoomCode, deviceId: DeviceId }),
  AUDIO_UNLOCKED: z.object({ roomCode: RoomCode, deviceId: DeviceId }),
  DEVICE_RENAME: z.object({ roomCode: RoomCode, deviceId: DeviceId, displayName: z.string().min(1).max(60) }),
  SET_PERSONAL_VOLUME: z.object({ roomCode: RoomCode, deviceId: DeviceId, volume: Volume }),
  CLOCK_PING: z.object({ roomCode: RoomCode, nonce: z.string().min(1).max(80), clientSendMs: z.number() }),
  SYNC_REPORT: z.object({
    roomCode: RoomCode,
    deviceId: DeviceId,
    rttMs: z.number().nonnegative().optional(),
    clockOffsetMs: z.number().optional(),
    jitterMs: z.number().nonnegative().optional(),
    packetLossPct: z.number().min(0).max(100).optional(),
    bufferMs: z.number().nonnegative().optional(),
    estimatedOutputDelayMs: z.number().nonnegative().optional(),
    measuredDriftMs: z.number().optional(),
    audioContextState: z.enum(['suspended', 'running', 'closed', 'interrupted']).optional(),
    bluetoothMode: z.boolean().optional(),
    syncQuality: SyncQualitySchema,
  }),
  CALIBRATION_REPORT: z.object({
    roomCode: RoomCode,
    deviceId: DeviceId,
    automaticOffsetMs: z.number(),
    manualOffsetMs: z.number(),
    effectiveOffsetMs: z.number(),
  }),
  LEAVE_ROOM: z.object({ roomCode: RoomCode, deviceId: DeviceId }),

  START_BROADCAST: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), streamId: z.string().min(1) }),
  STOP_BROADCAST: z.object({ roomCode: RoomCode, hostToken: z.string().min(32) }),
  SOURCE_LOST: z.object({ roomCode: RoomCode, hostToken: z.string().min(32) }),
  SET_MASTER_VOLUME: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), volume: Volume }),
  SET_DEVICE_VOLUME: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), deviceId: DeviceId, volume: Volume }),
  MUTE_DEVICE: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), deviceId: DeviceId, muted: z.boolean() }),
  MUTE_ALL: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), muted: z.boolean() }),
  REMOVE_DEVICE: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), deviceId: DeviceId }),
  START_DEVICE_CALIBRATION: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), deviceId: DeviceId }),
  START_GLOBAL_CALIBRATION: z.object({ roomCode: RoomCode, hostToken: z.string().min(32) }),
  SET_DEVICE_DELAY: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), deviceId: DeviceId, delayMs: z.number().min(-250).max(500) }),
  SET_LATENCY_MODE: z.object({ roomCode: RoomCode, hostToken: z.string().min(32), mode: LatencyModeSchema }),
  CLOSE_ROOM: z.object({ roomCode: RoomCode, hostToken: z.string().min(32) }),
} as const;

export const ServerEventSchemas = {
  ROOM_JOINED: z.object({ room: RoomSnapshotSchema, device: DeviceSummarySchema, livekitToken: z.string() }),
  DEVICE_JOINED: DeviceSummarySchema,
  DEVICE_LEFT: z.object({ deviceId: DeviceId }),
  DEVICE_UPDATED: DeviceSummarySchema.partial().extend({ id: DeviceId }),
  BROADCAST_STARTED: z.object({ streamId: z.string(), broadcastStartTimestamp: z.number() }),
  BROADCAST_STOPPED: z.object({ reason: z.string().optional() }),
  SOURCE_LOST: z.object({}),
  SET_DEVICE_VOLUME: z.object({ deviceId: DeviceId, volume: Volume }),
  SET_MASTER_VOLUME: z.object({ volume: Volume }),
  MUTE_DEVICE: z.object({ deviceId: DeviceId, muted: z.boolean() }),
  MUTE_ALL: z.object({ muted: z.boolean() }),
  REMOVE_DEVICE: z.object({ deviceId: DeviceId, reason: z.string().optional() }),
  CLOCK_PONG: z.object({ nonce: z.string(), clientSendMs: z.number(), serverReceiveMs: z.number(), serverSendMs: z.number() }),
  SYNC_STATE: z.object({
    serverTimestamp: z.number(),
    streamId: z.string().nullable(),
    broadcastStartTimestamp: z.number().nullable(),
    targetPlayoutDelayMs: z.number().nonnegative(),
    latencyMode: LatencyModeSchema,
  }),
  START_CALIBRATION: z.object({ deviceId: DeviceId.optional() }),
  CALIBRATION_UPDATED: z.object({ deviceId: DeviceId, effectiveOffsetMs: z.number() }),
  HOST_DISCONNECTED: z.object({ gracePeriodMs: z.number() }),
  HOST_RECONNECTED: z.object({}),
  ROOM_CLOSED: z.object({ reason: z.string() }),
  ERROR: z.object({ code: z.string(), message: z.string() }),
} as const;

export type ClientEventName = keyof typeof ClientEventSchemas;
export type ServerEventName = keyof typeof ServerEventSchemas;
