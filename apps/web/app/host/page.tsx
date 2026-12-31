'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Room, RoomEvent, Track } from 'livekit-client';
import { io, Socket } from 'socket.io-client';
import QRCode from 'qrcode';
import { captureHostAudio, createLevelMeter, type CaptureMode, HostCaptureError } from '@/lib/audio/hostCapture';
import { detectHostCapabilities } from '@/lib/capabilities';

type Device = {
  id: string;
  displayName: string;
  browser?: string;
  os?: string;
  deviceCategory?: string;
  audioUnlocked?: boolean;
  hostAssignedVolume?: number;
  listenerVolume?: number;
  muted?: boolean;
  networkRTT?: number;
  networkJitter?: number;
  packetLoss?: number;
  estimatedOutputDelay?: number;
  syncDrift?: number;
  syncQuality?: string;
  calibrationOffset?: number;
};

type CreatedRoom = {
  room: { roomCode: string; name: string; listenerLimit: number; expiresAt: string };
  hostToken: string;
  livekitToken: string;
  livekitUrl: string;
  joinUrl: string;
};

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const socketUrl = process.env.NEXT_PUBLIC_SOCKET_URL ?? apiUrl;

export default function HostPage() {
  const [roomName, setRoomName] = useState('Ganesh Youth Association');
  const [created, setCreated] = useState<CreatedRoom | null>(null);
  const [qr, setQr] = useState('');
  const [devices, setDevices] = useState<Record<string, Device>>({});
  const [masterVolume, setMasterVolume] = useState(0.85);
  const [sourceStatus, setSourceStatus] = useState<'IDLE'|'CAPTURING'|'LIVE'|'LOST'>('IDLE');
  const [captureMode, setCaptureMode] = useState<CaptureMode>('SYSTEM_OR_SCREEN');
  const [captureError, setCaptureError] = useState('');
  const [level, setLevel] = useState(0);
  const [showSourcePicker, setShowSourcePicker] = useState(false);
  const [latencyMode, setLatencyMode] = useState<'ULTRA_LOW'|'BALANCED'|'HIGH_STABILITY'>('BALANCED');
  const socketRef = useRef<Socket | null>(null);
  const livekitRef = useRef<Room | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cleanupMeterRef = useRef<(() => void) | null>(null);
  const capabilities = useMemo(() => typeof window !== 'undefined' ? detectHostCapabilities() : null, []);

  useEffect(() => () => {
    socketRef.current?.disconnect();
    livekitRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    cleanupMeterRef.current?.();
  }, []);

  async function createRoom() {
    setCaptureError('');
    const response = await fetch(`${apiUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: roomName, listenerLimit: 50 }),
    });
    if (!response.ok) { setCaptureError('Unable to create the room. Check the Mad Booster API connection.'); return; }
    const data = await response.json() as CreatedRoom;
    setCreated(data);
    sessionStorage.setItem(`mb-host-${data.room.roomCode}`, data.hostToken);
    setQr(await QRCode.toDataURL(data.joinUrl, { width: 640, margin: 2, errorCorrectionLevel: 'M' }));

    const socket = io(socketUrl, { transports: ['websocket', 'polling'], reconnection: true });
    socketRef.current = socket;
    socket.on('connect', () => socket.emit('HOST_RECONNECT', { roomCode: data.room.roomCode, hostToken: data.hostToken }));
    socket.on('DEVICE_JOINED', (device: Device) => setDevices((old) => ({ ...old, [device.id]: { ...old[device.id], ...device } })));
    socket.on('DEVICE_UPDATED', (patch: Device) => setDevices((old) => ({ ...old, [patch.id]: { ...old[patch.id], ...patch } })));
    socket.on('DEVICE_LEFT', ({ deviceId }: { deviceId: string }) => setDevices((old) => { const next = { ...old }; delete next[deviceId]; return next; }));
    socket.on('ERROR', ({ message }: { message: string }) => setCaptureError(message));
  }

  async function ensureLiveKit(data: CreatedRoom) {
    if (livekitRef.current?.state === 'connected') return livekitRef.current;
    const tokenResponse = await fetch(`${apiUrl}/api/rooms/${data.room.roomCode}/host-token`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hostToken: data.hostToken }),
    });
    if (!tokenResponse.ok) throw new Error('HOST_TOKEN_REFRESH_FAILED');
    const fresh = await tokenResponse.json() as { token: string; livekitUrl: string };
    const room = new Room({ adaptiveStream: false, dynacast: false });
    room.on(RoomEvent.Disconnected, () => { if (sourceStatus === 'LIVE') setCaptureError('WebRTC connection lost. Select the source again if automatic reconnection does not recover.'); });
    await room.connect(fresh.livekitUrl, fresh.token, { autoSubscribe: false });
    livekitRef.current = room;
    return room;
  }

  async function startBroadcast(mode = captureMode) {
    if (!created) return;
    setCaptureError(''); setSourceStatus('CAPTURING');
    try {
      const room = await ensureLiveKit(created);
      const stream = await captureHostAudio(mode);
      const audioTrack = stream.getAudioTracks()[0]!;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = stream;
      audioTrack.addEventListener('ended', () => sourceLost());
      audioTrack.addEventListener('mute', () => setCaptureError('The selected audio source is currently muted by the browser or operating system.'));
      cleanupMeterRef.current?.();
      cleanupMeterRef.current = createLevelMeter(stream, setLevel);
      for (const pub of room.localParticipant.trackPublications.values()) {
        if (pub.track?.kind === Track.Kind.Audio) await room.localParticipant.unpublishTrack(pub.track);
      }
      await room.localParticipant.publishTrack(audioTrack, {
        name: 'mad-booster-music',
        source: Track.Source.ScreenShareAudio,
        forceStereo: true,
        dtx: false,
        red: true,
        audioPreset: { maxBitrate: 192_000 },
      });
      const streamId = `stream-${crypto.randomUUID()}`;
      socketRef.current?.emit('START_BROADCAST', { roomCode: created.room.roomCode, hostToken: created.hostToken, streamId });
      setSourceStatus('LIVE'); setShowSourcePicker(false);
    } catch (error) {
      setSourceStatus('IDLE');
      setCaptureError(error instanceof HostCaptureError ? error.message : 'Broadcast could not be started.');
    }
  }

  async function sourceLost() {
    if (!created) return;
    setSourceStatus('LOST');
    cleanupMeterRef.current?.(); cleanupMeterRef.current = null; setLevel(0);
    socketRef.current?.emit('SOURCE_LOST', { roomCode: created.room.roomCode, hostToken: created.hostToken });
  }

  async function stopBroadcast() {
    if (!created) return;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    cleanupMeterRef.current?.(); cleanupMeterRef.current = null;
    const publications = livekitRef.current?.localParticipant.trackPublications.values();
    if (publications) for (const pub of publications) if (pub.track) await livekitRef.current?.localParticipant.unpublishTrack(pub.track);
    socketRef.current?.emit('STOP_BROADCAST', { roomCode: created.room.roomCode, hostToken: created.hostToken });
    setSourceStatus('IDLE'); setLevel(0);
  }


  async function closeRoom() {
    if (!created) return;
    await stopBroadcast();
    socketRef.current?.emit('CLOSE_ROOM', { roomCode: created.room.roomCode, hostToken: created.hostToken });
    sessionStorage.removeItem(`mb-host-${created.room.roomCode}`);
    setTimeout(() => { window.location.href = '/'; }, 250);
  }

  function setMaster(value: number) {
    setMasterVolume(value);
    if (created) socketRef.current?.emit('SET_MASTER_VOLUME', { roomCode: created.room.roomCode, hostToken: created.hostToken, volume: value });
  }

  function setDeviceVolume(deviceId: string, volume: number) {
    setDevices((old) => ({ ...old, [deviceId]: { ...old[deviceId], hostAssignedVolume: volume } }));
    if (created) socketRef.current?.emit('SET_DEVICE_VOLUME', { roomCode: created.room.roomCode, hostToken: created.hostToken, deviceId, volume });
  }

  function setDelay(deviceId: string, delayMs: number) {
    setDevices((old) => ({ ...old, [deviceId]: { ...old[deviceId], calibrationOffset: delayMs } }));
    if (created) socketRef.current?.emit('SET_DEVICE_DELAY', { roomCode: created.room.roomCode, hostToken: created.hostToken, deviceId, delayMs });
  }

  function changeLatencyMode(mode: typeof latencyMode) {
    setLatencyMode(mode);
    if (created) socketRef.current?.emit('SET_LATENCY_MODE', { roomCode: created.room.roomCode, hostToken: created.hostToken, mode });
  }

  if (!created) {
    return <main className="app-shell"><header className="app-header container"><a className="brand" href="/"><span className="brand-mark">M</span>MAD BOOSTER</a></header><section className="setup-card container narrow">
      <div className="eyebrow">HOST SETUP</div><h1>Create Broadcast</h1><p className="muted-copy">Create a public room. Host control stays protected by a separate secret session token.</p>
      <label className="field"><span>Room Name</span><input value={roomName} onChange={(e) => setRoomName(e.target.value)} maxLength={80} /></label>
      <div className="field"><span>Listener Limit</span><div className="static-input">50 devices</div></div>
      <div className="capability-box"><strong>Host capture check</strong><span>{capabilities?.canRequestDisplayCapture ? 'Display capture API detected. Audio availability will be verified after you choose a source.' : 'This browser does not expose display capture. Use supported desktop Chrome/Edge or explicit Microphone Mode.'}</span></div>
      {captureError && <div className="error-box">{captureError}</div>}
      <button className="button primary wide" onClick={createRoom}>Create Room</button>
    </section></main>;
  }

  const deviceList = Object.values(devices);
  return <main className="app-shell">
    <header className="app-header container"><a className="brand" href="/"><span className="brand-mark">M</span>MAD BOOSTER</a><div className="room-live"><strong>Room {created.room.roomCode}</strong><span className={sourceStatus === 'LIVE' ? 'live-dot' : 'muted-copy'}>{sourceStatus === 'LIVE' ? '● LIVE' : sourceStatus}</span></div></header>
    <div className="dashboard container">
      <section className="dashboard-main">
        <div className="panel source-panel">
          <div className="panel-head"><div><div className="eyebrow">AUDIO SOURCE</div><h2>{sourceStatus === 'LIVE' ? (captureMode === 'TAB' ? 'Browser Tab Audio' : captureMode === 'MICROPHONE' ? 'Microphone Mode' : 'System / Shared Audio') : 'No active source'}</h2></div><button className="button secondary small" onClick={() => setShowSourcePicker(true)}>{sourceStatus === 'LIVE' ? 'Change Source' : 'Select Source'}</button></div>
          <div className="level-wrap"><div className="level-label"><span>Source Status: <b>{sourceStatus === 'LIVE' ? 'Receiving audio' : sourceStatus}</b></span><span>{Math.round(level * 100)}%</span></div><div className="level-meter"><i style={{width:`${Math.max(1, level * 100)}%`}} /></div></div>
          {sourceStatus === 'LIVE' && level < .01 && <p className="warning-copy">No audio detected from the selected source. Make sure music is playing and audio sharing was enabled.</p>}
          {captureError && <div className="error-box">{captureError}</div>}
        </div>

        <div className="panel master-panel"><div className="panel-head"><div><div className="eyebrow">MASTER</div><h2>Mad Booster Volume</h2></div><strong className="big-value">{Math.round(masterVolume*100)}%</strong></div><input aria-label="Master Mad Booster volume" className="range" type="range" min="0" max="1" step="0.01" value={masterVolume} onChange={(e)=>setMaster(Number(e.target.value))} /><div className="inline-actions"><button className="button secondary small" onClick={()=>created && socketRef.current?.emit('MUTE_ALL',{roomCode:created.room.roomCode,hostToken:created.hostToken,muted:true})}>Mute All</button><select className="select" value={latencyMode} onChange={(e)=>changeLatencyMode(e.target.value as typeof latencyMode)}><option value="ULTRA_LOW">Ultra Low Latency</option><option value="BALANCED">Balanced</option><option value="HIGH_STABILITY">High Stability</option></select></div></div>

        <div className="devices-title"><div><div className="eyebrow">CONNECTED DEVICES</div><h2>{deviceList.length} / 50</h2></div><button className="button secondary small" onClick={()=>created && socketRef.current?.emit('START_GLOBAL_CALIBRATION',{roomCode:created.room.roomCode,hostToken:created.hostToken})}>Calibrate All</button></div>
        <div className="device-grid">{deviceList.length === 0 ? <div className="empty-state">Waiting for listeners. Share the QR code or invite link.</div> : deviceList.map((d)=><article className="device-card" key={d.id}>
          <div className="device-head"><div><h3>{d.displayName}</h3><p>{d.deviceCategory ?? 'Device'} • {d.browser ?? 'Browser'} • {d.os ?? ''}</p></div><span className={`quality ${d.syncQuality === 'OUT_OF_SYNC' ? 'bad' : ''}`}>{d.syncQuality === 'OUT_OF_SYNC' ? '● Out of sync' : '● ' + (d.syncQuality ?? 'Connected')}</span></div>
          <div className="device-status-row"><span>{d.audioUnlocked ? '🔊 Speaker Enabled' : 'Speaker not enabled'}</span><span>Effective app gain {Math.round(masterVolume*(d.hostAssignedVolume??1)*(d.listenerVolume??1)*100)}%</span></div>
          <label className="mini-field"><span>Remote Mad Booster Volume <b>{Math.round((d.hostAssignedVolume??1)*100)}%</b></span><input className="range" type="range" min="0" max="1" step="0.01" value={d.hostAssignedVolume??1} onChange={(e)=>setDeviceVolume(d.id,Number(e.target.value))}/></label>
          <div className="metrics"><div><span>Latency</span><b>{Math.round(d.networkRTT??0)} ms</b></div><div><span>Jitter</span><b>{(d.networkJitter??0).toFixed(1)} ms</b></div><div><span>Output est.</span><b>{Math.round(d.estimatedOutputDelay??0)} ms</b></div><div><span>Drift</span><b>{(d.syncDrift??0)>0?'+':''}{Math.round(d.syncDrift??0)} ms</b></div></div>
          <label className="mini-field"><span>Device Delay <b>{Math.round(d.calibrationOffset??0)} ms</b></span><input className="range" type="range" min="-250" max="500" step="1" value={d.calibrationOffset??0} onChange={(e)=>setDelay(d.id,Number(e.target.value))}/></label>
          <div className="inline-actions wrap"><button className="button ghost small" onClick={()=>created&&socketRef.current?.emit('MUTE_DEVICE',{roomCode:created.room.roomCode,hostToken:created.hostToken,deviceId:d.id,muted:!d.muted})}>{d.muted?'Unmute':'Mute'}</button><button className="button ghost small" onClick={()=>created&&socketRef.current?.emit('START_DEVICE_CALIBRATION',{roomCode:created.room.roomCode,hostToken:created.hostToken,deviceId:d.id})}>Calibrate</button><button className="button danger small" onClick={()=>created&&socketRef.current?.emit('REMOVE_DEVICE',{roomCode:created.room.roomCode,hostToken:created.hostToken,deviceId:d.id})}>Remove</button></div>
        </article>)}</div>
      </section>

      <aside className="dashboard-side">
        <div className="panel invite-card"><div className="eyebrow">JOIN THIS ROOM</div>{qr && <img src={qr} alt={`QR code to join room ${created.room.roomCode}`} className="qr"/>}<strong className="room-code">{created.room.roomCode}</strong><button className="button secondary wide" onClick={()=>navigator.clipboard.writeText(created.joinUrl)}>Copy Invite</button>{'share' in navigator && <button className="button ghost wide" onClick={()=>navigator.share({title:'Join Mad Booster',url:created.joinUrl})}>Share Link</button>}<button className="button ghost wide" onClick={()=>document.querySelector<HTMLImageElement>('.qr')?.requestFullscreen?.()}>Fullscreen QR</button></div>
        <div className="panel truth-card"><div className="eyebrow">CAPTURE REALITY</div><p>Mad Booster can only broadcast audio returned by your browser. If this source is limited to a tab/window, switching music apps may require selecting a new source.</p></div>
        {sourceStatus === 'LIVE' ? <button className="button danger wide" onClick={stopBroadcast}>Stop Broadcast</button> : <button className="button primary wide" onClick={()=>setShowSourcePicker(true)}>Start Broadcast</button>}<button className="button ghost wide" onClick={closeRoom}>Close Room</button>
      </aside>
    </div>

    {showSourcePicker && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Choose audio source"><div className="modal-card"><button className="modal-close" aria-label="Close" onClick={()=>setShowSourcePicker(false)}>×</button><div className="eyebrow">CHOOSE AUDIO SOURCE</div><h2>What should Mad Booster broadcast?</h2><p className="muted-copy">The browser will show its native share picker. Make sure “Share audio” / “Also share system audio” is enabled when offered.</p>
      <button className="source-choice" onClick={()=>{setCaptureMode('SYSTEM_OR_SCREEN'); void startBroadcast('SYSTEM_OR_SCREEN')}}><b>Recommended</b><strong>Share System / Screen Audio</strong><span>Best for supported desktop browsers. May be mixed system audio.</span></button>
      <button className="source-choice" onClick={()=>{setCaptureMode('TAB'); void startBroadcast('TAB')}}><b>Alternative</b><strong>Share Browser Tab Audio</strong><span>Usually the most dependable browser-only music capture path.</span></button>
      <button className="source-choice" onClick={()=>{setCaptureMode('MICROPHONE'); void startBroadcast('MICROPHONE')}}><b>Optional</b><strong>Microphone Mode</strong><span>Explicit microphone capture. Never used as a hidden fallback.</span></button>
    </div></div>}
  </main>;
}
