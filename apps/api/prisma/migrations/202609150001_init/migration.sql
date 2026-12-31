CREATE TYPE "RoomStatus" AS ENUM ('CREATED', 'LIVE', 'PAUSED', 'CLOSED', 'EXPIRED');
CREATE TYPE "LatencyMode" AS ENUM ('ULTRA_LOW', 'BALANCED', 'HIGH_STABILITY');
CREATE TYPE "DeviceRole" AS ENUM ('HOST', 'LISTENER');

CREATE TABLE "Room" (
  "id" UUID NOT NULL,
  "roomCode" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "hostId" UUID NOT NULL,
  "status" "RoomStatus" NOT NULL DEFAULT 'CREATED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "broadcastStartedAt" TIMESTAMP(3),
  "masterVolume" DOUBLE PRECISION NOT NULL DEFAULT 1,
  "listenerLimit" INTEGER NOT NULL DEFAULT 50,
  "currentStreamId" TEXT,
  "targetPlayoutDelayMs" INTEGER NOT NULL DEFAULT 280,
  "latencyMode" "LatencyMode" NOT NULL DEFAULT 'BALANCED',
  CONSTRAINT "Room_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Room_roomCode_key" ON "Room"("roomCode");
CREATE INDEX "Room_expiresAt_idx" ON "Room"("expiresAt");

CREATE TABLE "HostSession" (
  "id" UUID NOT NULL,
  "roomId" UUID NOT NULL,
  "hostTokenHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "HostSession_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "HostSession_roomId_expiresAt_idx" ON "HostSession"("roomId", "expiresAt");

CREATE TABLE "Device" (
  "id" UUID NOT NULL,
  "roomId" UUID NOT NULL,
  "clientDeviceId" UUID NOT NULL,
  "displayName" TEXT NOT NULL,
  "role" "DeviceRole" NOT NULL DEFAULT 'LISTENER',
  "browser" TEXT,
  "os" TEXT,
  "deviceCategory" TEXT,
  "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "hostAssignedVolume" DOUBLE PRECISION NOT NULL DEFAULT 1,
  "listenerVolume" DOUBLE PRECISION NOT NULL DEFAULT 1,
  "muted" BOOLEAN NOT NULL DEFAULT false,
  "calibrationOffsetMs" DOUBLE PRECISION NOT NULL DEFAULT 0,
  CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Device_roomId_clientDeviceId_key" ON "Device"("roomId", "clientDeviceId");
CREATE INDEX "Device_roomId_lastSeenAt_idx" ON "Device"("roomId", "lastSeenAt");

CREATE TABLE "Calibration" (
  "id" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "roomId" UUID NOT NULL,
  "automaticOffsetMs" DOUBLE PRECISION NOT NULL,
  "manualOffsetMs" DOUBLE PRECISION NOT NULL,
  "effectiveOffsetMs" DOUBLE PRECISION NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Calibration_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Calibration_roomId_deviceId_createdAt_idx" ON "Calibration"("roomId", "deviceId", "createdAt");

ALTER TABLE "HostSession" ADD CONSTRAINT "HostSession_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Device" ADD CONSTRAINT "Device_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Calibration" ADD CONSTRAINT "Calibration_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Calibration" ADD CONSTRAINT "Calibration_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
