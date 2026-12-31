export type CaptureMode = 'SYSTEM_OR_SCREEN' | 'TAB' | 'MICROPHONE';

export class HostCaptureError extends Error {
  constructor(public readonly code: 'UNSUPPORTED' | 'NO_AUDIO_TRACK' | 'PERMISSION_DENIED' | 'CAPTURE_FAILED', message: string) {
    super(message);
  }
}

export async function captureHostAudio(mode: CaptureMode): Promise<MediaStream> {
  if (mode === 'MICROPHONE') {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
      });
    } catch (error: any) {
      throw new HostCaptureError(error?.name === 'NotAllowedError' ? 'PERMISSION_DENIED' : 'CAPTURE_FAILED', 'Microphone capture could not be started.');
    }
  }

  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new HostCaptureError('UNSUPPORTED', 'Mad Booster cannot access system audio from this browser/device. Try a supported desktop browser, share a browser tab containing the audio, or choose another supported audio source.');
  }

  try {
    const options = {
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        suppressLocalAudioPlayback: false,
      } as MediaTrackConstraints,
      ...(mode === 'SYSTEM_OR_SCREEN' ? { systemAudio: 'include', windowAudio: 'system' } : { systemAudio: 'exclude', windowAudio: 'window', preferCurrentTab: false }),
      surfaceSwitching: 'include',
      selfBrowserSurface: 'exclude',
    } as const;
    const stream = await navigator.mediaDevices.getDisplayMedia(options);

    const audioTrack = stream.getAudioTracks()[0];
    if (!audioTrack) {
      stream.getTracks().forEach((track) => track.stop());
      throw new HostCaptureError('NO_AUDIO_TRACK', 'Mad Booster cannot access system audio from this browser/device. Try a supported desktop browser, share a browser tab containing the audio, or choose another supported audio source.');
    }
    return stream;
  } catch (error: any) {
    if (error instanceof HostCaptureError) throw error;
    if (error?.name === 'NotAllowedError') throw new HostCaptureError('PERMISSION_DENIED', 'Audio sharing was not allowed. Choose a share source and enable audio in the browser share picker.');
    throw new HostCaptureError('CAPTURE_FAILED', 'The selected source could not be captured. Protected content or browser/OS restrictions may be blocking audio capture.');
  }
}

export function createLevelMeter(stream: MediaStream, onLevel: (level: number) => void): () => void {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);
  let frame = 0;
  const loop = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) { const n = (v - 128) / 128; sum += n * n; }
    onLevel(Math.min(1, Math.sqrt(sum / data.length) * 3));
    frame = requestAnimationFrame(loop);
  };
  loop();
  return () => { cancelAnimationFrame(frame); source.disconnect(); analyser.disconnect(); void ctx.close(); };
}
