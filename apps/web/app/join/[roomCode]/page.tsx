'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Room, RoomEvent, type RemoteAudioTrack, Track } from 'livekit-client';
import { io, Socket } from 'socket.io-client';
import { ClockSynchronizer, calculateNtpSample, classifyNetwork, classifySync, SmoothedDelayController } from '@mad-booster/sync-engine';
import { ListenerAudioPipeline } from '@/lib/audio/listenerPipeline';
import { defaultDeviceName, detectDevice, getPersistentDeviceId } from '@/lib/device';

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const socketUrl = process.env.NEXT_PUBLIC_SOCKET_URL ?? apiUrl;

type RoomInfo = { roomCode: string; name: string; status: string; listenerLimit: number; masterVolume: number };
type JoinedPayload = {
  room: { roomCode: string; name: string; status: string; masterVolume: number; currentStreamId: string | null; targetPlayoutDelayMs: number; latencyMode: string };
  device: { id: string; hostAssignedVolume: number; listenerVolume: number; muted: boolean; calibrationOffset?: number };
  livekitToken: string;
};

export default function JoinRoomPage() {
  const params = useParams<{ roomCode: string }>();
  const router = useRouter();
  const roomCode = useMemo(() => String(params.roomCode ?? '').toUpperCase(), [params.roomCode]);
  const [roomInfo, setRoomInfo] = useState<RoomInfo | null>(null);
  const [name, setName] = useState('');
  const [joined, setJoined] = useState<JoinedPayload | null>(null);
  const [speakerReady, setSpeakerReady] = useState(false);
  const [status, setStatus] = useState<'LOADING'|'READY'|'CONNECTING'|'SYNCHRONIZING'|'LIVE'|'RECONNECTING'|'WAITING'|'ERROR'>('LOADING');
  const [error, setError] = useState('');
  const [personalVolume, setPersonalVolume] = useState(0.9);
  const [masterVolume, setMasterVolume] = useState(1);
  const [hostAssignedVolume, setHostAssignedVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [targetDelayMs, setTargetDelayMs] = useState(320);
  const [appliedDelayMs, setAppliedDelayMs] = useState(0);
  const [manualOffsetMs, setManualOffsetMs] = useState(0);
  const [rttMs, setRttMs] = useState(0);
  const [jitterMs, setJitterMs] = useState(0);
  const [packetLoss, setPacketLoss] = useState(0);
  const [driftMs, setDriftMs] = useState(0);
  const [syncQuality, setSyncQuality] = useState<'EXCELLENT'|'GOOD'|'ADJUSTING'|'OUT_OF_SYNC'>('ADJUSTING');
  const [networkQuality, setNetworkQuality] = useState('GOOD');
  const [audioContextState, setAudioContextState] = useState('not-started');
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedOutput, setSelectedOutput] = useState('');
  const socketRef = useRef<Socket | null>(null);
  const roomRef = useRef<Room | null>(null);
  const remoteTrackRef = useRef<RemoteAudioTrack | null>(null);
  // Socket and LiveKit handlers are registered once, so they must read this ref instead of the speakerReady state.
  const speakerReadyRef = useRef(false);
  const pipelineRef = useRef(new ListenerAudioPipeline());
  const clockRef = useRef(new ClockSynchronizer());
  const delayControllerRef = useRef(new SmoothedDelayController());
  const clockPending = useRef(new Map<string, number>());
  const syncTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const deviceIdRef = useRef<string | null>(null);
  const volumeRef = useRef({ master: 1, host: 1, personal: 0.9, muted: false });
  const targetDelayRef = useRef(320);
  const manualOffsetRef = useRef(0);
  const appliedDelayRef = useRef(0);
  const jitterRef = useRef(0);

  useEffect(() => {
    setName(defaultDeviceName());
    fetch(`${apiUrl}/api/rooms/${roomCode}`)
      .then(async (r) => { if (!r.ok) throw new Error('Room not found'); return r.json(); })
      .then((data) => { setRoomInfo(data); setMasterVolume(data.masterVolume ?? 1); setStatus('READY'); })
      .catch(() => { setError('This Mad Booster room is unavailable, expired, or closed.'); setStatus('ERROR'); });
    return () => cleanup();
  }, [roomCode]);

  function cleanup() {
    if (syncTimerRef.current) clearInterval(syncTimerRef.current);
    if (statsTimerRef.current) clearInterval(statsTimerRef.current);
    socketRef.current?.disconnect();
    roomRef.current?.disconnect();
    void pipelineRef.current.close();
    void wakeLockRef.current?.release().catch(() => undefined);
  }

  async function joinRoom() {
    if (!roomInfo || !name.trim()) return;
    setStatus('CONNECTING'); setError('');
    const socket = io(socketUrl, { transports: ['websocket', 'polling'], reconnection: true, reconnectionAttempts: Infinity });
    socketRef.current = socket;
    const deviceInfo = detectDevice();
    const clientDeviceId = getPersistentDeviceId();

    socket.on('connect', () => {
      if (!joined) socket.emit('ROOM_JOIN', { roomCode, clientDeviceId, displayName: name.trim(), ...deviceInfo });
      else setStatus('SYNCHRONIZING');
    });
    socket.on('disconnect', () => setStatus('RECONNECTING'));
    socket.on('ERROR', ({ code, message }: { code: string; message: string }) => { setError(message); setStatus('ERROR'); if (code === 'ROOM_FULL') socket.disconnect(); });
    socket.on('ROOM_JOINED', async (payload: JoinedPayload) => {
      setJoined(payload);
      deviceIdRef.current = payload.device.id;
      volumeRef.current = { master: payload.room.masterVolume, host: payload.device.hostAssignedVolume, personal: payload.device.listenerVolume, muted: payload.device.muted };
      targetDelayRef.current = payload.room.targetPlayoutDelayMs;
      manualOffsetRef.current = payload.device.calibrationOffset ?? 0;
      setMasterVolume(payload.room.masterVolume); setHostAssignedVolume(payload.device.hostAssignedVolume); setPersonalVolume(payload.device.listenerVolume); setMuted(payload.device.muted); setManualOffsetMs(payload.device.calibrationOffset ?? 0); setTargetDelayMs(payload.room.targetPlayoutDelayMs);
      await connectLiveKit(payload);
      startClockSync(payload.device.id);
      startStats(payload.device.id);
      setStatus(playbackStatus(payload.room.currentStreamId ? 'SYNCHRONIZING' : 'WAITING'));
    });
    socket.on('BROADCAST_STARTED', () => setStatus(playbackStatus(speakerReadyRef.current ? 'SYNCHRONIZING' : 'WAITING')));
    socket.on('BROADCAST_STOPPED', () => { setStatus('WAITING'); remoteTrackRef.current = null; pipelineRef.current.fadeOutAndDetach(); });
    socket.on('SOURCE_LOST', () => { setStatus('WAITING'); remoteTrackRef.current = null; pipelineRef.current.fadeOutAndDetach(); });
    socket.on('SET_MASTER_VOLUME', ({ volume }: { volume: number }) => { setMasterVolume(volume); updateGain(volume, volumeRef.current.host, volumeRef.current.personal, volumeRef.current.muted); });
    socket.on('SET_DEVICE_VOLUME', ({ deviceId, volume }: { deviceId: string; volume: number }) => { if (deviceId === deviceIdRef.current) { setHostAssignedVolume(volume); updateGain(volumeRef.current.master, volume, volumeRef.current.personal, volumeRef.current.muted); } });
    socket.on('MUTE_DEVICE', ({ deviceId, muted: value }: { deviceId: string; muted: boolean }) => { if (deviceId === deviceIdRef.current) { setMuted(value); updateGain(volumeRef.current.master, volumeRef.current.host, volumeRef.current.personal, value); } });
    socket.on('MUTE_ALL', ({ muted: value }: { muted: boolean }) => { setMuted(value); updateGain(volumeRef.current.master, volumeRef.current.host, volumeRef.current.personal, value); });
    socket.on('CALIBRATION_UPDATED', ({ deviceId, effectiveOffsetMs }: { deviceId: string; effectiveOffsetMs: number }) => { if (deviceId === deviceIdRef.current) { manualOffsetRef.current = effectiveOffsetMs; setManualOffsetMs(effectiveOffsetMs); recalcDelay(targetDelayRef.current, effectiveOffsetMs); } });
    socket.on('SYNC_STATE', ({ targetPlayoutDelayMs }: { targetPlayoutDelayMs: number }) => { targetDelayRef.current = targetPlayoutDelayMs; setTargetDelayMs(targetPlayoutDelayMs); recalcDelay(targetPlayoutDelayMs, manualOffsetRef.current); });
    socket.on('START_CALIBRATION', ({ deviceId }: { deviceId?: string }) => {
      if (deviceId && deviceId !== deviceIdRef.current) return;
      const automaticOffsetMs = pipelineRef.current.getLatencyEstimateMs() + jitterRef.current * 2;
      const manualOffsetMs = manualOffsetRef.current;
      socketRef.current?.emit('CALIBRATION_REPORT', { roomCode, deviceId: deviceIdRef.current, automaticOffsetMs, manualOffsetMs, effectiveOffsetMs: manualOffsetMs });
    });
    socket.on('HOST_DISCONNECTED', () => setStatus('RECONNECTING'));
    socket.on('HOST_RECONNECTED', () => setStatus(playbackStatus(remoteTrackRef.current ? 'SYNCHRONIZING' : 'WAITING')));
    socket.on('REMOVE_DEVICE', ({ deviceId, reason }: { deviceId: string; reason?: string }) => { if (deviceId === deviceIdRef.current) { setError(reason ?? 'Removed by Host.'); setStatus('ERROR'); cleanup(); } });
    socket.on('ROOM_CLOSED', ({ reason }: { reason: string }) => { setError(reason); setStatus('ERROR'); cleanup(); });
    socket.on('CLOCK_PONG', (payload: { nonce: string; clientSendMs: number; serverReceiveMs: number; serverSendMs: number }) => {
      const t3 = Date.now(); const t0 = clockPending.current.get(payload.nonce) ?? payload.clientSendMs; clockPending.current.delete(payload.nonce);
      const sample = calculateNtpSample(t0, payload.serverReceiveMs, payload.serverSendMs, t3); clockRef.current.add(sample); const est = clockRef.current.estimate(); setRttMs(est.rttMs);
    });
  }

  // Audio can attach before the matching socket event arrives, so never downgrade a playing listener.
  function playbackStatus(fallback: 'SYNCHRONIZING' | 'WAITING') {
    return speakerReadyRef.current && remoteTrackRef.current ? 'LIVE' : fallback;
  }

  async function connectLiveKit(payload: JoinedPayload) {
    roomRef.current?.disconnect();
    remoteTrackRef.current = null;
    const room = new Room({ adaptiveStream: false, dynacast: false });
    roomRef.current = room;
    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio) return;
      remoteTrackRef.current = track as RemoteAudioTrack;
      if (speakerReadyRef.current) attachRemoteTrack(track as RemoteAudioTrack);
    });
    room.on(RoomEvent.Reconnecting, () => setStatus('RECONNECTING'));
    room.on(RoomEvent.Reconnected, () => setStatus(playbackStatus('SYNCHRONIZING')));
    // Rejoining replaces the room, so ignore the old one closing.
    room.on(RoomEvent.Disconnected, () => { if (roomRef.current === room) setStatus('RECONNECTING'); });
    await room.connect(process.env.NEXT_PUBLIC_LIVEKIT_URL ?? 'ws://localhost:7880', payload.livekitToken, { autoSubscribe: true });
  }

  async function enableSpeaker() {
    if (!joined) return;
    await pipelineRef.current.unlock();
    setAudioContextState(pipelineRef.current.context?.state ?? 'unknown');
    speakerReadyRef.current = true;
    setSpeakerReady(true);
    socketRef.current?.emit('AUDIO_UNLOCKED', { roomCode, deviceId: joined.device.id });
    updateGain(masterVolume, hostAssignedVolume, personalVolume, muted);
    if (remoteTrackRef.current) attachRemoteTrack(remoteTrackRef.current);
    await refreshOutputDevices();
    if ('wakeLock' in navigator) {
      try { wakeLockRef.current = await navigator.wakeLock.request('screen'); } catch {}
    }
  }

  function attachRemoteTrack(track: RemoteAudioTrack) {
    pipelineRef.current.attach(track.mediaStreamTrack);
    const volume = volumeRef.current;
    updateGain(volume.master, volume.host, volume.personal, volume.muted);
    recalcDelay(targetDelayRef.current, manualOffsetRef.current);
    setStatus('LIVE');
  }

  function updateGain(master: number, host: number, personal: number, isMuted: boolean) {
    volumeRef.current = { master, host, personal, muted: isMuted };
    pipelineRef.current.setVolumes(master, host, personal, isMuted);
  }

  function recalcDelay(target: number, manual: number) {
    const ctxLatency = pipelineRef.current.getLatencyEstimateMs();
    const currentJitterBuffer = Math.max(0, jitterRef.current * 2);
    const intrinsic = ctxLatency + currentJitterBuffer;
    const rawExtra = Math.max(0, target - intrinsic + manual);
    const smooth = delayControllerRef.current.update(rawExtra);
    appliedDelayRef.current = smooth; setAppliedDelayMs(smooth);
    pipelineRef.current.setExtraDelayMs(smooth);
    const drift = intrinsic + smooth - target;
    setDriftMs(drift); setSyncQuality(classifySync(drift));
  }

  function startClockSync(deviceId: string) {
    const ping = () => {
      const nonce = crypto.randomUUID(); const clientSendMs = Date.now(); clockPending.current.set(nonce, clientSendMs);
      socketRef.current?.emit('CLOCK_PING', { roomCode, nonce, clientSendMs });
    };
    ping(); syncTimerRef.current = setInterval(ping, 5000);
  }

  function startStats(deviceId: string) {
    const collect = async () => {
      const track = remoteTrackRef.current;
      let jitter = 0, loss = 0, buffer = 0;
      if (track) {
        const report = await track.getRTCStatsReport();
        report?.forEach((stat: any) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'audio') {
            jitter = Number(stat.jitter ?? 0) * 1000;
            const received = Number(stat.packetsReceived ?? 0), lost = Math.max(0, Number(stat.packetsLost ?? 0));
            loss = received + lost > 0 ? (lost / (received + lost)) * 100 : 0;
            buffer = Number(stat.jitterBufferEmittedCount ?? 0) > 0 ? (Number(stat.jitterBufferDelay ?? 0) / Number(stat.jitterBufferEmittedCount)) * 1000 : 0;
          }
        });
      }
      jitterRef.current = jitter; setJitterMs(jitter); setPacketLoss(loss);
      const output = pipelineRef.current.getLatencyEstimateMs();
      const intrinsic = output + buffer;
      const drift = intrinsic + appliedDelayRef.current - targetDelayRef.current;
      const quality = classifySync(drift);
      const clockEstimate = clockRef.current.estimate();
      setDriftMs(drift); setSyncQuality(quality); setNetworkQuality(classifyNetwork(clockEstimate.rttMs, jitter, loss));
      socketRef.current?.emit('SYNC_REPORT', {
        roomCode, deviceId, rttMs: clockEstimate.rttMs, clockOffsetMs: clockEstimate.offsetMs, jitterMs: jitter, packetLossPct: loss,
        bufferMs: buffer, estimatedOutputDelayMs: output, measuredDriftMs: drift, audioContextState: pipelineRef.current.context?.state ?? 'suspended', syncQuality: quality,
      });
    };
    statsTimerRef.current = setInterval(collect, 3000);
  }


  async function refreshOutputDevices() {
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.();
      setOutputDevices((devices ?? []).filter((d) => d.kind === 'audiooutput'));
    } catch { setOutputDevices([]); }
  }

  async function changeOutput(deviceId: string) {
    try {
      const changed = await pipelineRef.current.setOutputDevice(deviceId);
      if (changed) setSelectedOutput(deviceId);
    } catch { setError('This browser did not allow Mad Booster to switch the audio output. Use your device system output controls instead.'); }
  }

  function changePersonalVolume(value: number) {
    setPersonalVolume(value); updateGain(volumeRef.current.master, volumeRef.current.host, value, volumeRef.current.muted);
    if (joined) socketRef.current?.emit('SET_PERSONAL_VOLUME', { roomCode, deviceId: joined.device.id, volume: value });
  }

  useEffect(() => {
    const onVisibility = () => {
      const ctx = pipelineRef.current.context;
      setAudioContextState(ctx?.state ?? 'not-started');
      if (document.visibilityState === 'visible' && speakerReady && ctx?.state === 'suspended') setStatus('WAITING');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [speakerReady]);

  if (status === 'LOADING') return <main className="listener-shell"><div className="listener-card"><div className="brand"><span className="brand-mark">M</span>MAD BOOSTER</div><p className="muted-copy">Loading room…</p></div></main>;
  if (status === 'ERROR') return <main className="listener-shell"><div className="listener-card"><div className="brand"><span className="brand-mark">M</span>MAD BOOSTER</div><div className="error-box">{error}</div><button className="button secondary wide" onClick={()=>router.push('/')}>Back Home</button></div></main>;

  if (!joined) return <main className="listener-shell"><div className="listener-card"><div className="brand"><span className="brand-mark">M</span>MAD BOOSTER</div><div className="eyebrow">ROOM {roomCode}</div><h1>{roomInfo?.name}</h1><p className="muted-copy">Choose a name so the Host can identify this device.</p><label className="field"><span>Device Name</span><input value={name} onChange={(e)=>setName(e.target.value)} maxLength={60}/></label><button className="button primary wide" onClick={joinRoom}>Join</button><p className="tiny-copy">No account required. Mad Booster uses an anonymous device UUID stored locally; it does not use invasive fingerprinting.</p></div></main>;

  return <main className="listener-shell"><div className="listener-card connected">
    <div className="listener-top"><div className="brand"><span className="brand-mark">M</span>MAD BOOSTER</div><span className={status === 'LIVE' ? 'live-dot' : 'muted-copy'}>{status === 'LIVE' ? '● LIVE' : status.replace('_',' ')}</span></div>
    <div className="eyebrow">{roomCode}</div><h1>{joined.room.name}</h1>
    {!speakerReady ? <div className="unlock-panel"><div className="speaker-icon">🔊</div><h2>Enable your speaker</h2><p>Tap once to allow Mad Booster to play synchronized audio.</p><button className="button primary wide tall" onClick={enableSpeaker}>Enable Speaker</button></div> : <>
      <div className="ready-banner">🔊 <div><strong>SPEAKER READY</strong><span>{status === 'WAITING' ? 'Waiting for Host audio…' : status === 'RECONNECTING' ? 'Reconnecting…' : 'Synchronized playback active'}</span></div></div>
      {audioContextState === 'suspended' && <div className="warning-box">Mad Booster was paused by your device. Return to this page and tap Resume Speaker. <button className="button small secondary" onClick={enableSpeaker}>Resume Speaker</button></div>}
      <div className="listener-metric"><span>Synchronization</span><b className={`quality ${syncQuality==='OUT_OF_SYNC'?'bad':''}`}>● {syncQuality.replace('_',' ')}</b></div>
      <div className="metrics listener-metrics"><div><span>Network RTT</span><b>{Math.round(rttMs)} ms</b></div><div><span>Jitter</span><b>{jitterMs.toFixed(1)} ms</b></div><div><span>Target delay</span><b>{Math.round(targetDelayMs)} ms</b></div><div><span>Applied delay</span><b>{Math.round(appliedDelayMs)} ms</b></div></div>
      <label className="mini-field listener-volume"><span>Mad Booster Volume <b>{Math.round(personalVolume*100)}%</b></span><input aria-label="Personal Mad Booster volume" className="range" type="range" min="0" max="1" step="0.01" value={personalVolume} onChange={(e)=>changePersonalVolume(Number(e.target.value))}/></label>
      <div className="listener-metric"><span>Network</span><b>{networkQuality}</b></div>{outputDevices.length > 0 && <label className="mini-field"><span>Output</span><select className="select wide" value={selectedOutput} onChange={(e)=>void changeOutput(e.target.value)}><option value="">System default</option>{outputDevices.filter(d=>d.deviceId).map((d,i)=><option key={d.deviceId || i} value={d.deviceId}>{d.label || `Audio output ${i+1}`}</option>)}</select></label>}<div className="listener-metric"><span>Physical device volume</span><b>Use your device buttons</b></div>
      <div className="inline-actions"><button className="button secondary" onClick={()=>{setMuted(!muted); updateGain(masterVolume,hostAssignedVolume,personalVolume,!muted)}}>{muted?'Unmute':'Mute'}</button><button className="button ghost" onClick={()=>{cleanup(); router.push('/')}}>Leave Session</button></div>
    </>}
  </div></main>;
}
