import { z } from 'zod';

export const LatencyModeSchema = z.enum(['ULTRA_LOW', 'BALANCED', 'HIGH_STABILITY']);
export type LatencyMode = z.infer<typeof LatencyModeSchema>;

export const SyncQualitySchema = z.enum(['EXCELLENT', 'GOOD', 'ADJUSTING', 'OUT_OF_SYNC']);
export type SyncQuality = z.infer<typeof SyncQualitySchema>;

export const NetworkQualitySchema = z.enum(['EXCELLENT', 'GOOD', 'WEAK', 'UNSTABLE']);
export type NetworkQuality = z.infer<typeof NetworkQualitySchema>;

export const DeviceRoleSchema = z.enum(['HOST', 'LISTENER']);
export type DeviceRole = z.infer<typeof DeviceRoleSchema>;

export const RoomStatusSchema = z.enum(['CREATED', 'LIVE', 'PAUSED', 'CLOSED', 'EXPIRED']);
export type RoomStatus = z.infer<typeof RoomStatusSchema>;

export const DeviceSummarySchema = z.object({
  id: z.string().uuid(),
  displayName: z.string().min(1).max(60),
  browser: z.string().max(80).optional(),
  os: z.string().max(80).optional(),
  deviceCategory: z.string().max(40).optional(),
  audioUnlocked: z.boolean(),
  hostAssignedVolume: z.number().min(0).max(1),
  listenerVolume: z.number().min(0).max(1),
  muted: z.boolean(),
  networkRTT: z.number().nonnegative().optional(),
  networkJitter: z.number().nonnegative().optional(),
  packetLoss: z.number().min(0).max(100).optional(),
  clockOffset: z.number().optional(),
  estimatedOutputDelay: z.number().nonnegative().optional(),
  calibrationOffset: z.number().optional(),
  syncDrift: z.number().optional(),
  syncQuality: SyncQualitySchema.optional(),
  networkQuality: NetworkQualitySchema.optional(),
});
export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;

export const RoomSnapshotSchema = z.object({
  roomCode: z.string(),
  name: z.string(),
  status: RoomStatusSchema,
  masterVolume: z.number().min(0).max(1),
  listenerLimit: z.number().int().min(1).max(50),
  connectedListeners: z.number().int().nonnegative(),
  currentStreamId: z.string().nullable(),
  targetPlayoutDelayMs: z.number().int().nonnegative(),
  latencyMode: LatencyModeSchema,
  broadcastStartedAt: z.string().datetime().nullable(),
});
export type RoomSnapshot = z.infer<typeof RoomSnapshotSchema>;
