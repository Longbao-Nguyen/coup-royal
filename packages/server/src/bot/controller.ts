/** Per-room bot orchestrator: policy dispatch, human-like pacing, emotes (no chat), and gentle movement. */
import type { Command, CoupCard, GameEvent, GameState } from '@coup-royal/engine';
import { Action, COUP_CARDS_ORDER, type BotStyle } from './constants';
import { getNeuralPolicy } from './neural';
import { ruleBasedOptimalAct } from './ruleBased';
import { GameTracker } from './tracker';

type EmoteKind = 1 | 2 | 3 | 4;

export interface BotActor {
  id: string;
  style: BotStyle;
  x: number;
  y: number;
}

export interface BotRoomHooks {
  getGame(): GameState | null;
  getBotActors(): BotActor[];
  executeCommand(playerId: string, cmd: Command): void;
  sendEmote(playerId: string, kind: EmoteKind): void;
  sendPos(playerId: string, x: number, y: number): void;
}

const ALL_STYLES: readonly BotStyle[] = ['optimal', 'iql', 'iql-ppo', 'h-kl-ppo'];

// Matches SPAWN_POS in packages/client/src/arena.ts
const SPAWN_POS: Record<number, [number, number][]> = {
  3: [[28, 82], [66, 82], [47, 88]],
  4: [[26, 82], [68, 82], [79, 68], [15, 68]],
  5: [[30, 83], [63, 83], [80, 67], [14, 68], [47, 89]],
};

export class BotStyleBag {
  private bag: BotStyle[] = [];

  next(rng: () => number = Math.random): BotStyle {
    if (this.bag.length === 0) {
      this.bag = [...ALL_STYLES];
      for (let i = this.bag.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
      }
    }
    return this.bag.pop()!;
  }
}

interface PendingEmote {
  playerId: string;
  kind: EmoteKind;
  at: number;
}

export class BotController {
  private tracker = new GameTracker();
  private actionTimers = new Map<string, { phaseKey: string; at: number }>();
  private coinTimers = new Map<number, number>();
  private pendingEmotes: PendingEmote[] = [];
  private lastEmoteAt = new Map<string, number>();
  private nextIdleCheckAt = 0;
  private nextMoveAt = new Map<string, number>();
  private moveTarget = new Map<string, { x: number; y: number }>();
  private rng: () => number;

  constructor(private hooks: BotRoomHooks, rng: () => number = Math.random) {
    this.rng = rng;
  }

  private randRange(minMs: number, maxMs: number): number {
    return Math.round(minMs + this.rng() * (maxMs - minMs));
  }

  onGameStart(state: GameState, now: number) {
    this.tracker.reset(state);
    this.actionTimers.clear();
    this.coinTimers.clear();
    this.pendingEmotes = [];
    this.lastEmoteAt.clear();
    this.nextMoveAt.clear();
    this.moveTarget.clear();
    this.nextIdleCheckAt = now + this.randRange(4000, 7000);

    const spawns = SPAWN_POS[state.players.length] ?? SPAWN_POS[5];
    const bots = this.hooks.getBotActors();
    const botIds = new Set(bots.map((b) => b.id));
    state.players.forEach((p, idx) => {
      if (botIds.has(p.id)) {
        const [sx, sy] = spawns[idx % spawns.length];
        this.hooks.sendPos(p.id, sx, sy);
        this.nextMoveAt.set(p.id, now + this.randRange(2500, 6000));
      }
    });
  }

  onGameUpdate(state: GameState, events: GameEvent[], now: number) {
    this.tracker.onEvents(state, events);
    this.queueReactionEmotes(state, events, now);
  }

  /** Called every server tick (~200ms) while a game is running. */
  tick(now: number) {
    const state = this.hooks.getGame();
    if (!state || state.phase.kind === 'gameover') return;

    const bots = this.hooks.getBotActors();
    if (bots.length === 0) return;

    const botById = new Map(bots.map((b) => [b.id, b]));

    // 1. Fire any due scheduled emotes (never chat)
    if (this.pendingEmotes.length > 0) {
      const remaining: PendingEmote[] = [];
      for (const em of this.pendingEmotes) {
        if (now >= em.at) {
          const p = state.players.find((x) => x.id === em.playerId);
          const last = this.lastEmoteAt.get(em.playerId) ?? 0;
          if (p?.alive && botById.has(em.playerId) && now - last >= 4500) {
            this.lastEmoteAt.set(em.playerId, now);
            this.hooks.sendEmote(em.playerId, em.kind);
          }
        } else {
          remaining.push(em);
        }
      }
      this.pendingEmotes = remaining;
    }

    // 2. Collect bot-owned floor coins after a short visual delay
    for (const c of state.floorCoins) {
      if (!botById.has(c.owner)) continue;
      let due = this.coinTimers.get(c.id);
      if (due === undefined) {
        due = now + this.randRange(900, 1700);
        this.coinTimers.set(c.id, due);
      }
      if (now >= due) {
        this.coinTimers.delete(c.id);
        this.hooks.executeCommand(c.owner, { type: 'collect', player: c.owner, coinId: c.id });
        // Re-fetch state in case collect mutated it
        return;
      }
    }

    // 3. Check which bots need to act in the current phase
    const ph = state.phase;
    const phaseKey = this.phaseKey(state);
    const actingBotIds = this.dueActorsForPhase(state, botById);

    for (const pid of actingBotIds) {
      const existing = this.actionTimers.get(pid);
      if (!existing || existing.phaseKey !== phaseKey) {
        const delay = this.delayForPhase(ph.kind);
        // Clamp so bot always acts safely before deadline
        const deadline = 'deadline' in ph ? ph.deadline : now + 15_000;
        const maxAt = Math.max(now + 400, deadline - 800);
        this.actionTimers.set(pid, { phaseKey, at: Math.min(now + delay, maxAt) });
        continue;
      }
      if (now >= existing.at) {
        this.actionTimers.delete(pid);
        const bot = botById.get(pid)!;
        this.performBotStep(state, bot, now);
        // One bot command per tick keeps UI transitions smooth and readable
        return;
      }
    }

    // 4. Subtle ambient movement & rare idle emotes so bots feel alive
    this.tickAmbient(state, bots, now);
  }

  private phaseKey(state: GameState): string {
    const ph = state.phase;
    const dl = 'deadline' in ph ? ph.deadline : 0;
    const who = 'player' in ph ? ph.player : 'actor' in ph ? ph.actor : '';
    return `${state.round}:${ph.kind}:${who}:${dl}`;
  }

  private delayForPhase(kind: GameState['phase']['kind']): number {
    switch (kind) {
      case 'action': return this.randRange(5000, 15000);
      case 'react': return this.randRange(800, 2200);
      case 'challengeBlock': return this.randRange(900, 2200);
      case 'lose': return this.randRange(1000, 2200);
      case 'exchange': return this.randRange(1400, 2800);
      case 'priest': return this.randRange(1200, 2200);
      default: return 1000;
    }
  }

  private dueActorsForPhase(state: GameState, botById: Map<string, BotActor>): string[] {
    const ph = state.phase;
    switch (ph.kind) {
      case 'action':
      case 'lose':
      case 'exchange':
        return botById.has(ph.player) ? [ph.player] : [];
      case 'priest':
        return botById.has(ph.actor) ? [ph.actor] : [];
      case 'react':
      case 'challengeBlock':
        return ph.eligible.filter((id) => !ph.passed.includes(id) && botById.has(id));
      default:
        return [];
    }
  }

  private selectPolicyAction(style: BotStyle, state: GameState, playerId: string, exchangeKept: number[] = []): number {
    const obs = this.tracker.observe(state, playerId, exchangeKept);
    if (style === 'optimal') {
      return ruleBasedOptimalAct(obs, false, this.rng);
    }
    const policy = getNeuralPolicy(style);
    return policy.act(obs, false, this.rng);
  }

  private performBotStep(state: GameState, bot: BotActor, _now: number) {
    const ph = state.phase;
    if (ph.kind === 'priest') {
      this.hooks.executeCommand(bot.id, { type: 'closePriest', player: bot.id });
      return;
    }

    if (ph.kind === 'exchange') {
      const p = state.players.find((x) => x.id === bot.id)!;
      const hiddenCards = p.influence.filter((i) => !i.revealed).map((i) => i.card);
      const pool: CoupCard[] = [...hiddenCards, ...ph.offered];
      const keptCardIds: number[] = [];

      for (let step = 0; step < ph.keepCount; step++) {
        const actId = this.selectPolicyAction(bot.style, state, bot.id, keptCardIds);
        const cardIdx = actId - Action.CHOOSE_CARD_BASE;
        keptCardIds.push(cardIdx);
      }

      // Map chosen card types to distinct indices in pool
      const keepIndices: number[] = [];
      const used = new Set<number>();
      for (const cIdx of keptCardIds) {
        const cardName = COUP_CARDS_ORDER[cIdx];
        const idx = pool.findIndex((c, i) => !used.has(i) && c === cardName);
        if (idx >= 0) {
          used.add(idx);
          keepIndices.push(idx);
        }
      }
      // Safety fallback if anything didn't match
      for (let i = 0; i < pool.length && keepIndices.length < ph.keepCount; i++) {
        if (!used.has(i)) {
          used.add(i);
          keepIndices.push(i);
        }
      }
      keepIndices.sort((a, b) => a - b);

      const returned = pool.filter((_, i) => !used.has(i));
      this.tracker.recordExchangeReturned(bot.id, returned);
      this.hooks.executeCommand(bot.id, { type: 'exchange', player: bot.id, keep: keepIndices });
      return;
    }

    const actionId = this.selectPolicyAction(bot.style, state, bot.id);
    const cmd = this.tracker.decodeCommand(state, bot.id, actionId, this.rng);
    this.hooks.executeCommand(bot.id, cmd);
  }

  /** Tasteful probabilistic emote rules for bots (no chat). */
  private queueReactionEmotes(state: GameState, events: GameEvent[], now: number) {
    const botIds = new Set(this.hooks.getBotActors().map((b) => b.id));
    if (botIds.size === 0) return;

    const schedule = (playerId: string, kind: EmoteKind, prob: number, minDelay = 450, maxDelay = 1200) => {
      if (!botIds.has(playerId)) return;
      const p = state.players.find((x) => x.id === playerId);
      if (!p?.alive) return;
      if (this.rng() < prob) {
        this.pendingEmotes.push({ playerId, kind, at: now + this.randRange(minDelay, maxDelay) });
      }
    };

    for (const ev of events) {
      switch (ev.type) {
        case 'declare': {
          const a = ev.action;
          // Aggressive declarations sometimes taunt
          if (a.type === 'coup' || a.type === 'assassinate') {
            schedule(a.actor, 2, 0.30, 350, 900);
            if (a.target) schedule(a.target, this.rng() < 0.65 ? 4 : 2, 0.30, 500, 1100);
          } else if (a.type === 'steal' && a.target) {
            schedule(a.target, 4, 0.22, 500, 1000);
          } else if (a.type === 'tax' || a.type === 'exchange') {
            // Subtle bluff/confidence spin
            schedule(a.actor, 3, 0.14, 400, 1000);
          }
          break;
        }
        case 'block': {
          // Blocker occasionally taunts or spins
          schedule(ev.blocker, this.rng() < 0.6 ? 2 : 3, 0.32, 350, 900);
          break;
        }
        case 'blockStands': {
          // Blocker gloats slightly after successful block
          schedule(ev.blocker, 2, 0.28, 700, 1300);
          break;
        }
        case 'challenge': {
          // Client already auto-plays jump/sad immediately; add an occasional follow-up taunt from winner
          const winner = ev.success ? ev.challenger : ev.challenged;
          schedule(winner, 2, 0.25, 1600, 2200);
          break;
        }
        case 'royalBought': {
          schedule(ev.player, 3, 0.24, 400, 1000);
          break;
        }
        case 'handmaidOn': {
          schedule(ev.player, 3, 0.35, 350, 850);
          break;
        }
        case 'royalUsed': {
          if (ev.card === 'Priest' || ev.card === 'King') {
            schedule(ev.player, 3, 0.25, 450, 1000);
          }
          break;
        }
        case 'fizzle': {
          if (ev.reason === 'handmaid') {
            schedule(ev.action.actor, 4, 0.45, 400, 900);
            if (ev.action.target) schedule(ev.action.target, 2, 0.45, 400, 900);
          }
          break;
        }
      }
    }
  }

  private tickAmbient(state: GameState, bots: BotActor[], now: number) {
    // Smooth multi-tick plaza wandering so bots visibly walk across the arena
    for (const bot of bots) {
      const p = state.players.find((x) => x.id === bot.id);
      if (!p?.alive) {
        this.moveTarget.delete(bot.id);
        continue;
      }
      const tgt = this.moveTarget.get(bot.id);
      if (tgt) {
        const dx = tgt.x - bot.x;
        const dy = tgt.y - bot.y;
        const dist = Math.hypot(dx, dy);
        const step = 4.2; // ~21%/sec across 200ms ticks, matching human WASD pace
        if (dist <= step) {
          this.moveTarget.delete(bot.id);
          this.hooks.sendPos(bot.id, Math.round(tgt.x * 10) / 10, Math.round(tgt.y * 10) / 10);
        } else {
          const nx = bot.x + (dx / dist) * step;
          const ny = bot.y + (dy / dist) * step;
          this.hooks.sendPos(bot.id, Math.round(nx * 10) / 10, Math.round(ny * 10) / 10);
        }
        continue;
      }
      const moveAt = this.nextMoveAt.get(bot.id) ?? 0;
      if (now >= moveAt) {
        this.nextMoveAt.set(bot.id, now + this.randRange(4000, 8500));
        if (this.rng() < 0.7) {
          // Pick a destination across the plaza 20..50 units away
          for (let tries = 0; tries < 8; tries++) {
            const cx = 10 + this.rng() * 74;
            const cy = 56 + this.rng() * 34;
            if (Math.hypot(cx - bot.x, cy - bot.y) >= 20) {
              this.moveTarget.set(bot.id, { x: cx, y: cy });
              break;
            }
          }
        }
      }
    }

    // Rare idle emote
    if (now >= this.nextIdleCheckAt) {
      this.nextIdleCheckAt = now + this.randRange(4500, 8000);
      const aliveBots = bots.filter((b) => state.players.find((x) => x.id === b.id)?.alive);
      if (aliveBots.length > 0 && this.rng() < 0.22) {
        const pick = aliveBots[Math.floor(this.rng() * aliveBots.length)];
        const last = this.lastEmoteAt.get(pick.id) ?? 0;
        if (now - last >= 10_000) {
          this.lastEmoteAt.set(pick.id, now);
          const kind: EmoteKind = this.rng() < 0.65 ? 3 : 1;
          this.hooks.sendEmote(pick.id, kind);
        }
      }
    }
  }
}
