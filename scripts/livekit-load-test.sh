#!/usr/bin/env sh
set -eu
: "${LIVEKIT_URL:?Set LIVEKIT_URL, e.g. wss://livekit.madbooster.example.com}"
: "${LIVEKIT_API_KEY:?Set LIVEKIT_API_KEY}"
: "${LIVEKIT_API_SECRET:?Set LIVEKIT_API_SECRET}"
ROOM="${1:-mad-booster-load-50}"

# LiveKit CLI uses simulated media. Mad Booster's target workload is one audio publisher + 50 subscribers.
lk load-test \
  --url "$LIVEKIT_URL" \
  --api-key "$LIVEKIT_API_KEY" \
  --api-secret "$LIVEKIT_API_SECRET" \
  --room "$ROOM" \
  --audio-publishers 1 \
  --subscribers 50
