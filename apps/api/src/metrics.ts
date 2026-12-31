import client from 'prom-client';

client.collectDefaultMetrics({ prefix: 'mad_booster_' });

export const activeRooms = new client.Gauge({ name: 'mad_booster_active_rooms', help: 'Active Mad Booster rooms' });
export const socketConnections = new client.Gauge({ name: 'mad_booster_socket_connections', help: 'Current Socket.IO connections' });
export const reconnects = new client.Counter({ name: 'mad_booster_reconnects_total', help: 'Observed reconnects' });
export const roomFailures = new client.Counter({ name: 'mad_booster_room_failures_total', help: 'Room operation failures', labelNames: ['code'] as const });
export const listenerRtt = new client.Histogram({ name: 'mad_booster_listener_rtt_ms', help: 'Listener control-plane RTT in milliseconds', buckets: [10,20,40,80,120,250,500,1000] });
export const listenerPacketLoss = new client.Histogram({ name: 'mad_booster_listener_packet_loss_pct', help: 'Listener WebRTC packet loss percent', buckets: [0.1,0.5,1,2,3,5,8,15,30] });

export async function metricsText(): Promise<string> { return client.register.metrics(); }
export const metricsContentType = client.register.contentType;
