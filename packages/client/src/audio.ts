/**
 * Lightweight Web Audio synthesizer for SFX + upbeat royalty-free chiptune BGM.
 * Zero external files needed; unlocks cleanly on first user pointer/key gesture.
 */

type SfxName =
  | 'click' | 'coinDrop' | 'coinPickup' | 'card' | 'challenge'
  | 'block' | 'handmaid' | 'royal' | 'emote' | 'turn' | 'win' | 'fizzle' | 'sad';

const MUTE_KEY = 'coup-royal-muted';

class SoundEngine {
  private ctx: AudioContext | null = null;
  private bgmTimer: number | null = null;
  private step = 0;
  private muted = localStorage.getItem(MUTE_KEY) === '1';
  private bgmActive = false;

  get isMuted(): boolean { return this.muted; }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    if (this.bgmActive && !this.muted && !this.bgmTimer) this.startLoop();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    if (this.muted) this.stopLoop();
    else { this.unlock(); if (this.bgmActive) this.startLoop(); }
    return this.muted;
  }

  startBgm() {
    this.bgmActive = true;
    if (!this.muted) { this.unlock(); if (this.ctx && !this.bgmTimer) this.startLoop(); }
  }

  stopBgm() {
    this.bgmActive = false;
    this.stopLoop();
  }

  private stopLoop() {
    if (this.bgmTimer !== null) { clearInterval(this.bgmTimer); this.bgmTimer = null; }
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, slideTo?: number) {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  /** Cheerful 128 BPM C-major plaza chiptune loop (16th-note sequencer). */
  private startLoop() {
    this.stopLoop();
    // Frequencies (Hz): C4..G5
    const N: Record<string, number> = {
      C3: 130.8, D3: 146.8, E3: 164.8, F3: 174.6, G3: 196.0, A3: 220.0,
      C4: 261.6, D4: 293.7, E4: 329.6, F4: 349.2, G4: 392.0, A4: 440.0, B4: 493.9,
      C5: 523.3, D5: 587.3, E5: 659.3, F5: 698.5, G5: 784.0,
    };
    // 32-step (2-bar) upbeat melody & bouncy bass (I - V - vi - IV)
    const lead = [
      'E5', '', 'G5', '', 'E5', 'D5', 'C5', '',
      'D5', '', 'G4', '', 'B4', 'D5', 'G5', '',
      'E5', '', 'C5', '', 'A4', 'C5', 'E5', '',
      'F5', 'E5', 'D5', 'C5', 'D5', '', 'G4', '',
    ];
    const bass = [
      'C3', '', 'G3', '', 'C3', '', 'G3', '',
      'G3', '', 'D3', '', 'G3', '', 'D3', '',
      'A3', '', 'E3', '', 'A3', '', 'E3', '',
      'F3', '', 'C3', '', 'G3', '', 'D3', '',
    ];
    this.bgmTimer = window.setInterval(() => {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      const i = this.step % 32;
      this.step++;
      const l = lead[i], b = bass[i];
      if (l) this.tone(N[l], 0.14, 'triangle', 0.045);
      if (b) this.tone(N[b], 0.16, 'sine', 0.04);
      // Light rhythmic tick on offbeats
      if (i % 4 === 2) this.tone(1400, 0.025, 'square', 0.008);
    }, 155);
  }

  play(name: SfxName) {
    if (this.muted) return;
    this.unlock();
    switch (name) {
      case 'click':
        this.tone(520, 0.045, 'square', 0.05, 0, 660); break;
      case 'coinDrop':
        this.tone(880, 0.08, 'triangle', 0.09, 0, 1175);
        this.tone(1175, 0.09, 'triangle', 0.07, 0.06); break;
      case 'coinPickup':
        this.tone(988, 0.07, 'square', 0.06, 0);
        this.tone(1319, 0.14, 'square', 0.06, 0.06); break;
      case 'card':
        this.tone(330, 0.07, 'triangle', 0.08, 0, 220); break;
      case 'challenge':
        this.tone(440, 0.11, 'sawtooth', 0.07, 0);
        this.tone(587, 0.18, 'sawtooth', 0.08, 0.1); break;
      case 'block':
        this.tone(392, 0.08, 'square', 0.06, 0);
        this.tone(311, 0.14, 'square', 0.06, 0.07); break;
      case 'handmaid':
        this.tone(523, 0.1, 'sine', 0.08, 0);
        this.tone(659, 0.1, 'sine', 0.08, 0.07);
        this.tone(784, 0.16, 'sine', 0.08, 0.14); break;
      case 'royal':
        this.tone(587, 0.09, 'triangle', 0.08, 0);
        this.tone(880, 0.16, 'triangle', 0.09, 0.08); break;
      case 'emote':
        this.tone(440, 0.06, 'sine', 0.07, 0, 660); break;
      case 'sad':
        this.tone(392, 0.16, 'triangle', 0.07, 0);
        this.tone(330, 0.16, 'triangle', 0.07, 0.14);
        this.tone(262, 0.28, 'triangle', 0.07, 0.28, 220); break;
      case 'turn':
        this.tone(523, 0.08, 'triangle', 0.07, 0);
        this.tone(659, 0.12, 'triangle', 0.07, 0.07); break;
      case 'fizzle':
        this.tone(320, 0.16, 'sawtooth', 0.06, 0, 140); break;
      case 'win':
        [523, 659, 784, 1046].forEach((f, idx) => this.tone(f, 0.18, 'triangle', 0.09, idx * 0.11));
        break;
    }
  }
}

export const sound = new SoundEngine();

