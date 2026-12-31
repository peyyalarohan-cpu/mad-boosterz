import { AccessToken } from 'livekit-server-sdk';
import { env } from '../config.js';

export async function createLiveKitToken(input: {
  roomCode: string;
  identity: string;
  name: string;
  role: 'HOST' | 'LISTENER';
}): Promise<string> {
  const at = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    identity: input.identity,
    name: input.name,
    ttl: '2h',
    metadata: JSON.stringify({ role: input.role, roomCode: input.roomCode }),
  });

  at.addGrant({
    room: input.roomCode,
    roomJoin: true,
    canPublish: input.role === 'HOST',
    canPublishData: false,
    canSubscribe: true,
  });

  return at.toJwt();
}
