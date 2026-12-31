export type HostCapability = {
  canRequestDisplayCapture: boolean;
  canCaptureTabAudio: boolean | 'unknown';
  canCaptureWindowAudio: boolean | 'unknown';
  canCaptureSystemAudio: boolean | 'unknown';
  supportsWebRTC: boolean;
  supportsWebAudio: boolean;
  supportsAudioWorklet: boolean;
  supportsMediaRecorder: boolean;
  supportsOutputSelection: boolean;
  supportsWakeLock: boolean;
};

export function detectHostCapabilities(): HostCapability {
  if (typeof window === 'undefined') {
    return { canRequestDisplayCapture: false, canCaptureTabAudio: 'unknown', canCaptureWindowAudio: 'unknown', canCaptureSystemAudio: 'unknown', supportsWebRTC: false, supportsWebAudio: false, supportsAudioWorklet: false, supportsMediaRecorder: false, supportsOutputSelection: false, supportsWakeLock: false };
  }
  const mediaDevices = navigator.mediaDevices as MediaDevices & { getDisplayMedia?: typeof navigator.mediaDevices.getDisplayMedia };
  const AudioContextCtor = window.AudioContext;
  const audioContextProto = AudioContextCtor?.prototype as AudioContext & { setSinkId?: (id: string) => Promise<void> };
  return {
    canRequestDisplayCapture: !!mediaDevices?.getDisplayMedia,
    // There is no reliable preflight API that guarantees a returned audio track.
    canCaptureTabAudio: typeof mediaDevices?.getDisplayMedia === 'function' ? 'unknown' : false,
    canCaptureWindowAudio: typeof mediaDevices?.getDisplayMedia === 'function' ? 'unknown' : false,
    canCaptureSystemAudio: typeof mediaDevices?.getDisplayMedia === 'function' ? 'unknown' : false,
    supportsWebRTC: 'RTCPeerConnection' in window,
    supportsWebAudio: !!AudioContextCtor,
    supportsAudioWorklet: !!AudioContextCtor && 'audioWorklet' in AudioContextCtor.prototype,
    supportsMediaRecorder: 'MediaRecorder' in window,
    supportsOutputSelection: !!audioContextProto?.setSinkId || 'setSinkId' in HTMLMediaElement.prototype,
    supportsWakeLock: 'wakeLock' in navigator,
  };
}
