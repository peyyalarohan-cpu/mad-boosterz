import { effectiveGain } from '@mad-booster/sync-engine';

export class ListenerAudioPipeline {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private delay: DelayNode | null = null;
  private gain: GainNode | null = null;
  private stream: MediaStream | null = null;
  private masterVolume = 1;
  private hostVolume = 1;
  private personalVolume = 1;
  private muted = false;

  async unlock(): Promise<void> {
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' });
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  get context(): AudioContext | null { return this.ctx; }

  attach(track: MediaStreamTrack): void {
    if (!this.ctx) throw new Error('AUDIO_NOT_UNLOCKED');
    this.detach();
    this.stream = new MediaStream([track]);
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.delay = this.ctx.createDelay(2);
    this.gain = this.ctx.createGain();
    this.delay.delayTime.value = 0;
    this.gain.gain.value = effectiveGain(this.masterVolume, this.hostVolume, this.personalVolume, this.muted);
    this.source.connect(this.delay).connect(this.gain).connect(this.ctx.destination);
  }

  detach(): void {
    try { this.source?.disconnect(); } catch {}
    try { this.delay?.disconnect(); } catch {}
    try { this.gain?.disconnect(); } catch {}
    this.source = null; this.delay = null; this.gain = null; this.stream = null;
  }

  fadeOutAndDetach(durationMs = 120): void {
    if (!this.ctx || !this.gain) { this.detach(); return; }
    const end = this.ctx.currentTime + Math.max(20, durationMs) / 1000;
    this.gain.gain.cancelScheduledValues(this.ctx.currentTime);
    this.gain.gain.setValueAtTime(this.gain.gain.value, this.ctx.currentTime);
    this.gain.gain.linearRampToValueAtTime(0, end);
    window.setTimeout(() => this.detach(), Math.max(20, durationMs) + 20);
  }

  setExtraDelayMs(ms: number): void {
    if (!this.ctx || !this.delay) return;
    const target = Math.max(0, Math.min(2000, ms)) / 1000;
    this.delay.delayTime.cancelScheduledValues(this.ctx.currentTime);
    this.delay.delayTime.linearRampToValueAtTime(target, this.ctx.currentTime + 0.25);
  }

  setVolumes(master: number, host: number, personal: number, muted = false): void {
    this.masterVolume = master; this.hostVolume = host; this.personalVolume = personal; this.muted = muted;
    if (!this.ctx || !this.gain) return;
    const target = effectiveGain(master, host, personal, muted);
    this.gain.gain.cancelScheduledValues(this.ctx.currentTime);
    this.gain.gain.linearRampToValueAtTime(target, this.ctx.currentTime + 0.04);
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    if (!this.ctx) return false;
    const ctx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (!ctx.setSinkId) return false;
    await ctx.setSinkId(deviceId);
    return true;
  }

  getLatencyEstimateMs(): number {
    if (!this.ctx) return 0;
    const output = 'outputLatency' in this.ctx ? this.ctx.outputLatency : 0;
    return (this.ctx.baseLatency + (output || 0)) * 1000;
  }

  async close(): Promise<void> {
    this.detach();
    await this.ctx?.close();
    this.ctx = null;
  }
}
