import type { SoundPreset } from '../types';

class AudioAlarmEngine {
  private ctx: AudioContext | null = null;
  private loopTimer: number | null = null;
  private activeOscillators: OscillatorNode[] = [];

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public playOnce(preset: SoundPreset): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    if (preset === 'exchange_bell') {
      // Crisp double trading-floor bell chime
      const freqs = [1046.5, 1318.5, 1568.0];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + idx * 0.11);

        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.32, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.11 + 0.65);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.68);
        this.trackOscillator(osc);
      });
      return;
    }

    if (preset === 'urgent_siren') {
      // High-urgency alternating two-tone alarm
      for (let i = 0; i < 4; i++) {
        const start = now + i * 0.22;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(i % 2 === 0 ? 880 : 1174.66, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.24, start + 0.02);
        gain.gain.setValueAtTime(0.24, start + 0.17);
        gain.gain.linearRampToValueAtTime(0.001, start + 0.2);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.21);
        this.trackOscillator(osc);
      }
      return;
    }

    // sharp_pulse: rapid triple high-clarity beep
    for (let i = 0; i < 3; i++) {
      const start = now + i * 0.16;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1480, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.2, start + 0.01);
      gain.gain.setValueAtTime(0.2, start + 0.09);
      gain.gain.linearRampToValueAtTime(0.001, start + 0.12);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.13);
      this.trackOscillator(osc);
    }
  }

  public startLoop(preset: SoundPreset): void {
    this.stopLoop();
    this.playOnce(preset);
    this.loopTimer = window.setInterval(() => {
      this.playOnce(preset);
    }, 1800);
  }

  public stopLoop(): void {
    if (this.loopTimer !== null) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    for (const osc of this.activeOscillators) {
      try {
        osc.stop();
      } catch {
        // Already stopped
      }
    }
    this.activeOscillators = [];
  }

  private trackOscillator(osc: OscillatorNode): void {
    this.activeOscillators.push(osc);
    osc.onended = () => {
      this.activeOscillators = this.activeOscillators.filter((o) => o !== osc);
    };
  }
}

export const audioAlarm = new AudioAlarmEngine();
