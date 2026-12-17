import {
  applyCommand, createGame, legalCommands, tick, viewFor, PLAYER_COLORS, MAX_NAME, CODE_LEN, DEFAULT_SETTINGS,
  type ClientMsg, type GameEvent, type GameState, type LobbyPlayer, type RoomView, type ServerMsg, type Settings,
} from '@coup-royal/engine';
import { BotController, BotStyleBag } from './bot/controller';
import type { BotStyle } from './bot/constants';

export interface Conn { send(m: ServerMsg): void }

interface Member {
  id: string; token: string; name: string; color: string; ready: boolean;
  conn: Conn | null; x: number; y: number;
  isBot: boolean; botStyle: BotStyle | null;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rid = (n: number) => Array.from({ length: n }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
const clamp = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d;

export class Room {
  members: Member[] = [];
  hostId = '';
  phase: 'lobby' | 'playing' = 'lobby';
  settings: Settings = { ...DEFAULT_SETTINGS };
  game: GameState | null = null;
  private styleBag = new BotStyleBag();
  private bots: BotController;

  constructor(public code: string, private clock: () => number) {
    this.bots = new BotController({
      getGame: () => this.game,
      getBotActors: () =>
        this.members
          .filter((m): m is Member & { botStyle: BotStyle } =>
            m.botStyle !== null && (m.isBot || (!m.conn && this.settings.botReplace)),
          )
          .map((m) => ({ id: m.id, style: m.botStyle, x: m.x, y: m.y })),
      executeCommand: (playerId, cmd) => {
        const m = this.get(playerId);
        if (m) this.command(m, cmd);
      },
      sendEmote: (playerId, kind) => {
        const m = this.get(playerId);
        if (m) this.relay(m, { t: 'emote', id: m.id, kind }, true);
      },
      sendPos: (playerId, x, y) => {
        const m = this.get(playerId);
        if (m) this.position(m, x, y);
      },
    });
  }

  /* ---- membership ---- */
  add(conn: Conn): Member | string {
    if (this.phase !== 'lobby') return 'Game already in progress';
    if (this.members.length >= 5) return 'Room is full';
    const used = new Set(this.members.map((m) => m.color));
    const m: Member = {
      id: 'p' + rid(6), token: rid(24), name: `Player ${this.members.length + 1}`,
      color: PLAYER_COLORS.find((c) => !used.has(c))!, ready: false, conn, x: 50, y: 80,
      isBot: false, botStyle: null,
    };
    this.members.push(m);
    if (!this.hostId) this.hostId = m.id;
    return m;
  }
  addBot(m: Member): string | void {
    if (m.id !== this.hostId) return 'Only the host can add bots';
    if (this.phase !== 'lobby') return 'Game already in progress';
    if (this.members.length >= 5) return 'Room is full';
    const usedColors = new Set(this.members.map((x) => x.color));
    const availColors = PLAYER_COLORS.filter((c) => !usedColors.has(c));
    const color = availColors[Math.floor(Math.random() * availColors.length)] ?? PLAYER_COLORS[0];
    const usedNames = new Set(this.members.map((x) => x.name));
    let num = 1;
    while (usedNames.has(`Bot ${num}`)) num++;
    const bot: Member = {
      id: 'b' + rid(6), token: '', name: `Bot ${num}`,
      color, ready: true, conn: null, x: 50, y: 80,
      isBot: true, botStyle: this.styleBag.next(),
    };
    this.members.push(bot);
    this.broadcastRoom();
  }
  removeBot(m: Member, id: string): string | void {
    if (m.id !== this.hostId) return 'Only the host can remove bots';
    if (this.phase !== 'lobby') return 'Not in lobby';
    const target = this.get(id);
    if (!target || !target.isBot) return 'Bot not found';
    this.members = this.members.filter((x) => x !== target);
    this.broadcastRoom();
  }
  byToken(token?: string) { return token ? this.members.find((m) => !m.isBot && m.token === token) : undefined; }
  get(id: string) { return this.members.find((m) => m.id === id); }

  /** Leave voluntarily or disconnect. Returns true if the room has no humans left and should be deleted. */
  drop(m: Member): boolean {
    m.conn = null;
    if (this.phase === 'lobby') {
      this.members = this.members.filter((x) => x !== m);
      if (this.hostId === m.id) {
        const next = this.members.find((x) => !x.isBot);
        if (next) this.hostId = next.id;
      }
    } else {
      if (this.settings.botReplace && !m.isBot && !m.botStyle) {
        m.botStyle = this.styleBag.next();
      }
      if (this.hostId === m.id) {
        const next = this.members.find((x) => !x.isBot && x.conn);
        if (next) this.hostId = next.id;
      }
    }
    if (!this.members.some((x) => !x.isBot && x.conn)) return true;
    this.broadcastRoom();
    return false;
  }

  /* ---- lobby actions ---- */
  profile(m: Member, name?: string, color?: string): string | void {
    if (this.phase !== 'lobby') return 'Not in lobby';
    if (m.ready) return 'Cancel ready first';
    if (name !== undefined) {
      const n = String(name).trim().slice(0, MAX_NAME);
      if (n) m.name = n;
    }
    if (color !== undefined) {
      if (!PLAYER_COLORS.includes(color)) return 'Invalid color';
      if (this.members.some((x) => x !== m && x.color === color)) return 'Color already taken';
      m.color = color;
    }
    this.broadcastRoom();
  }
  setReady(m: Member, ready: boolean): string | void {
    if (this.phase !== 'lobby') return 'Not in lobby';
    m.ready = !!ready;
    this.broadcastRoom();
  }
  setSettings(m: Member, s: Partial<Settings>): string | void {
    if (m.id !== this.hostId) return 'Only the host can change settings';
    if (this.phase !== 'lobby') return 'Not in lobby';
    const cur = this.settings;
    this.settings = {
      slowStart: s.slowStart === undefined ? cur.slowStart : !!s.slowStart,
      turnTimerSec: clamp(s.turnTimerSec, 15, 60, cur.turnTimerSec),
      reactionTimerSec: clamp(s.reactionTimerSec, 5, 60, cur.reactionTimerSec),
      passVoting: s.passVoting === undefined ? cur.passVoting : !!s.passVoting,
      botReplace: s.botReplace === undefined ? cur.botReplace : !!s.botReplace,
    };
    this.broadcastRoom();
  }
  start(m: Member): string | void {
    if (m.id !== this.hostId) return 'Only the host can start';
    if (this.phase !== 'lobby') return 'Already started';
    const n = this.members.length;
    if (n < 3) return 'Need at least 3 players';
    if (!this.members.every((x) => x.ready && (x.conn || x.isBot))) return 'Everyone must be ready';
    const created = createGame(this.members.map((x) => ({ id: x.id, name: x.name })), this.settings,
      (Math.random() * 2 ** 31) | 0, this.clock());
    this.game = created.state;
    this.phase = 'playing';
    this.broadcastRoom();
    this.bots.onGameStart(this.game, this.clock());
    this.broadcastGame(created.events);
  }

  /* ---- gameplay ---- */
  command(m: Member, cmd: any): string | void {
    if (this.phase !== 'playing' || !this.game) return 'No game running';
    const r = applyCommand(this.game, { ...cmd, player: m.id }, this.clock());
    if (r.error) return r.error;
    this.game = r.state;
    this.broadcastGame(r.events);
  }
  private alive(m: Member) { return !!this.game?.players.find((p) => p.id === m.id)?.alive; }
  relay(m: Member, msg: ServerMsg, needAlive: boolean) {
    if (this.phase !== 'playing') return;
    if (needAlive && !this.alive(m)) return;
    for (const o of this.members) if (o !== m) o.conn?.send(msg);
  }
  position(m: Member, x: number, y: number) {
    if (!isFinite(x) || !isFinite(y)) return;
    m.x = Math.max(0, Math.min(100, x)); m.y = Math.max(0, Math.min(100, y));
    this.relay(m, { t: 'pos', id: m.id, x: m.x, y: m.y }, false);   // spectators may move too
  }

  tick() {
    if (this.phase !== 'playing' || !this.game) return;
    const prevPhase = this.game.phase;
    const r = tick(this.game, this.clock());
    this.game = r.state;
    const phaseChanged = r.state.phase.kind !== prevPhase.kind
      || ('deadline' in r.state.phase && 'deadline' in prevPhase && r.state.phase.deadline !== prevPhase.deadline);
    if (r.events.length || phaseChanged) this.broadcastGame(r.events);
    if (r.events.some((e) => e.type === 'returnToLobby')) {
      this.backToLobby();
      return;
    }
    this.bots.tick(this.clock());
  }
  private backToLobby() {
    this.phase = 'lobby'; this.game = null;
    this.members = this.members.filter((m) => m.conn || m.isBot);
    // Re-shuffle bot styles on rematch so styles stay hidden across games
    this.styleBag = new BotStyleBag();
    this.members.forEach((m) => {
      if (m.isBot) { m.ready = true; m.botStyle = this.styleBag.next(); }
      else { m.ready = false; m.botStyle = null; }
    });
    if (!this.members.some((m) => m.id === this.hostId)) {
      const next = this.members.find((m) => !m.isBot);
      if (next) this.hostId = next.id;
    }
    this.broadcastRoom();
  }

  /* ---- views ---- */
  roomView(m: Member): RoomView {
    const players: LobbyPlayer[] = this.members.map((x) => ({
      id: x.id, name: x.name, color: x.color, ready: x.ready, host: x.id === this.hostId,
      connected: x.isBot || !!x.conn, ...(x.isBot ? { bot: true } : {}),
    }));
    return { code: this.code, you: m.id, phase: this.phase, players, settings: this.settings };
  }
  broadcastRoom() { for (const m of this.members) m.conn?.send({ t: 'room', room: this.roomView(m) }); }
  sendState(m: Member) {
    m.conn?.send({ t: 'room', room: this.roomView(m) });
    if (this.game) m.conn?.send({ t: 'game', view: viewFor(this.game, m.id), events: [], now: this.clock() });
  }
  broadcastGame(events: GameEvent[]) {
    if (!this.game) return;
    this.bots.onGameUpdate(this.game, events, this.clock());
    for (const m of this.members)
      m.conn?.send({ t: 'game', view: viewFor(this.game, m.id), events, now: this.clock() });
  }
}

/** Routes client messages to rooms. Transport-agnostic so it can be unit-tested. */
export class Hub {
  rooms = new Map<string, Room>();
  private sessions = new Map<Conn, { room: Room; member: Member }>();
  constructor(private clock: () => number = Date.now) {}

  private newCode() {
    let c: string;
    do { c = rid(CODE_LEN); } while (this.rooms.has(c));
    return c;
  }
  private err(conn: Conn, msg: string) { conn.send({ t: 'error', msg }); }

  private attach(conn: Conn, room: Room, m: Member) {
    m.conn = conn;
    if (!m.isBot) m.botStyle = null;
    this.sessions.set(conn, { room, member: m });
    conn.send({ t: 'hello', token: m.token, id: m.id });
    room.sendState(m);
    room.broadcastRoom();
  }

  handle(conn: Conn, msg: ClientMsg) {
    const sess = this.sessions.get(conn);
    switch (msg.t) {
      case 'create': {
        if (sess) return this.err(conn, 'Already in a room');
        const room = new Room(this.newCode(), this.clock);
        this.rooms.set(room.code, room);
        const m = room.add(conn) as Member;
        this.attach(conn, room, m);
        return;
      }
      case 'join': case 'rejoin': {
        if (sess) return this.err(conn, 'Already in a room');
        const room = this.rooms.get(String(msg.code ?? '').toUpperCase());
        if (!room) return this.err(conn, 'Room not found');
        const existing = room.byToken(msg.t === 'rejoin' ? msg.token : msg.token);
        if (existing) { this.attach(conn, room, existing); return; }
        if (msg.t === 'rejoin') return this.err(conn, 'Session expired');
        const m = room.add(conn);
        if (typeof m === 'string') return this.err(conn, m);
        this.attach(conn, room, m);
        return;
      }
    }
    if (!sess) return this.err(conn, 'Not in a room');
    const { room, member } = sess;
    let e: string | void = undefined;
    switch (msg.t) {
      case 'profile': e = room.profile(member, msg.name, msg.color); break;
      case 'ready': e = room.setReady(member, msg.ready); break;
      case 'settings': e = room.setSettings(member, msg.settings ?? {}); break;
      case 'addBot': e = room.addBot(member); break;
      case 'removeBot': e = room.removeBot(member, String(msg.id ?? '')); break;
      case 'start': e = room.start(member); break;
      case 'cmd': e = room.command(member, msg.cmd); break;
      case 'pos': room.position(member, +msg.x, +msg.y); break;
      case 'emote':
        if ([1, 2, 3, 4].includes(msg.kind)) room.relay(member, { t: 'emote', id: member.id, kind: msg.kind }, true);
        break;
      case 'chat': {
        const text = String(msg.text ?? '').trim().slice(0, 16);
        if (text) room.relay(member, { t: 'chat', id: member.id, text }, true);
        break;
      }
      case 'leave': this.disconnect(conn, true); conn.send({ t: 'left' }); return;
    }
    if (e) this.err(conn, e);
  }

  disconnect(conn: Conn, _voluntary = false) {
    const sess = this.sessions.get(conn);
    if (!sess) return;
    this.sessions.delete(conn);
    if (sess.room.drop(sess.member)) this.rooms.delete(sess.room.code);
  }

  tick() { for (const r of this.rooms.values()) r.tick(); }
}

export { legalCommands };


