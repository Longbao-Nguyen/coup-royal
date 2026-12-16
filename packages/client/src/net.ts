import type { ClientMsg, ServerMsg } from '@coup-royal/engine';

type Handler = (m: ServerMsg) => void;

const KEY = 'coup-royal-session';
export const session = {
  get(): { code: string; token: string } | null { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } },
  set(v: { code: string; token: string }) { sessionStorage.setItem(KEY, JSON.stringify(v)); },
  clear() { sessionStorage.removeItem(KEY); },
};

/** Thin WebSocket wrapper: queues messages until open, auto-reconnects, rejoins the stored session. */
export class Net {
  private ws!: WebSocket;
  private queue: ClientMsg[] = [];
  private onMsg: Handler;
  private onStatus: (ok: boolean) => void;
  private url: string;
  constructor(onMsg: Handler, onStatus: (ok: boolean) => void) {
    this.onMsg = onMsg; this.onStatus = onStatus;
    const raw = (import.meta.env.VITE_SERVER as string | undefined)?.trim();
    const host = raw
      ? raw.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://').replace(/\/+$/, '')
      : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:8787`;
    this.url = host;
    this.connect();
  }
  private connect() {
    this.ws = new WebSocket(this.url);
    this.ws.onopen = () => {
      this.onStatus(true);
      const s = session.get();
      if (s) this.ws.send(JSON.stringify({ t: 'rejoin', code: s.code, token: s.token } satisfies ClientMsg));
      for (const m of this.queue.splice(0)) this.ws.send(JSON.stringify(m));
    };
    this.ws.onmessage = (e) => this.onMsg(JSON.parse(e.data));
    this.ws.onclose = () => { this.onStatus(false); setTimeout(() => this.connect(), 1500); };
  }
  send(m: ClientMsg) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); else this.queue.push(m);
  }
}
