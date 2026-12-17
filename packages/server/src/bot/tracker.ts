/** Headless observation encoder, memory tracker, and action decoder matching rl/coup_royal_rl/env.py. */
import {
  ASSASSINATE_COST,
  COIN_CAP,
  COUP_COST,
  ROYAL_COST,
  type ActionDecl,
  type Command,
  type CoupCard,
  type GameEvent,
  type GameState,
} from '@coup-royal/engine';
import {
  Action,
  BLOCK_ACTION_TO_CARD,
  CARD_TO_BLOCK_ACTION,
  COUP_CARDS_ORDER,
  COUP_TO_IDX,
  HISTORY_FEAT_DIM,
  HISTORY_LEN,
  MAX_PLAYERS,
  NUM_ACTIONS,
  NUM_COUP,
  NUM_ROYAL,
  OBS_DIM,
  OutcomeFlag,
  PendingActionType,
  PhaseKind,
  ROYAL_TO_IDX,
  decodeGuardAction,
  guardAction,
  type BotObservation,
} from './constants';

interface HistoryEntry {
  actorAbs: number;
  actionId: number;
  targetAbs: number; // -1 if none
  outcome: OutcomeFlag;
}

const ACTION_TYPE_TO_PENDING: Record<ActionDecl['type'], PendingActionType> = {
  income: PendingActionType.INCOME,
  foreignAid: PendingActionType.FOREIGN_AID,
  coup: PendingActionType.COUP,
  tax: PendingActionType.TAX,
  assassinate: PendingActionType.ASSASSINATE,
  steal: PendingActionType.STEAL,
  exchange: PendingActionType.EXCHANGE,
  buyRoyal: PendingActionType.BUY_ROYAL,
  useRoyal: PendingActionType.USE_ROYAL,
};

const CLAIM_FOR_ACTION: Partial<Record<ActionDecl['type'], number>> = {
  tax: COUP_TO_IDX.Duke,
  assassinate: COUP_TO_IDX.Assassin,
  steal: COUP_TO_IDX.Captain,
  exchange: COUP_TO_IDX.Ambassador,
};

function absToRel(observerIdx: number, targetIdx: number, n: number): number {
  return (targetIdx - observerIdx + n) % n;
}

function relToAbs(observerIdx: number, relT: number, n: number): number {
  return (observerIdx + relT) % n;
}

function encodeActionDecl(a: ActionDecl, actorIdx: number, idToIdx: Map<string, number>, n: number): number {
  const relT = a.target !== undefined ? absToRel(actorIdx, idToIdx.get(a.target) ?? actorIdx, n) : 0;
  switch (a.type) {
    case 'income': return Action.INCOME;
    case 'foreignAid': return Action.FOREIGN_AID;
    case 'tax': return Action.TAX;
    case 'exchange': return Action.EXCHANGE;
    case 'buyRoyal': return Action.BUY_ROYAL;
    case 'coup': return Action.COUP_BASE + relT - 1;
    case 'assassinate': return Action.ASSASSINATE_BASE + relT - 1;
    case 'steal': return Action.STEAL_BASE + relT - 1;
    case 'useRoyal':
      switch (a.royal) {
        case 'Handmaid': return Action.ROYAL_HANDMAID;
        case 'Prince': return relT === 0 ? Action.ROYAL_PRINCE_SELF : Action.ROYAL_PRINCE_BASE + relT - 1;
        case 'Priest': return Action.ROYAL_PRIEST_BASE + relT - 1;
        case 'King': return Action.ROYAL_KING_BASE + relT - 1;
        case 'Guard': return guardAction(relT, COUP_TO_IDX[a.guess ?? 'Duke']);
        default: return Action.INCOME;
      }
  }
}

export class GameTracker {
  private n = 0;
  private idToIdx = new Map<string, number>();
  // priestMem[observer][target][cardIdx]
  private priestMem: Float32Array[][] = [];
  // exchangeMem[observer][cardIdx]
  private exchangeMem: Float32Array[] = [];
  // knownTrashed[observer][cardIdx]
  private knownTrashed: Float32Array[] = [];
  private history: HistoryEntry[] = [];
  private lastAction: { actorAbs: number; actionId: number; targetAbs: number } | null = null;
  private prevHands = new Map<string, CoupCard[]>();

  reset(state: GameState) {
    this.n = state.players.length;
    this.idToIdx.clear();
    state.players.forEach((p, idx) => this.idToIdx.set(p.id, idx));
    this.priestMem = Array.from({ length: this.n }, () =>
      Array.from({ length: this.n }, () => new Float32Array(NUM_COUP)),
    );
    this.exchangeMem = Array.from({ length: this.n }, () => new Float32Array(NUM_COUP));
    this.knownTrashed = Array.from({ length: this.n }, () => new Float32Array(NUM_COUP));
    this.history = [];
    this.lastAction = null;
    this.snapshotHands(state);
  }

  private snapshotHands(state: GameState) {
    this.prevHands.clear();
    for (const p of state.players) {
      this.prevHands.set(
        p.id,
        p.influence.filter((i) => !i.revealed).map((i) => i.card),
      );
    }
  }

  private clearPriestOf(targetIdx: number) {
    for (let obs = 0; obs < this.n; obs++) this.priestMem[obs][targetIdx].fill(0);
  }

  private clearAllExchangeMem() {
    for (let obs = 0; obs < this.n; obs++) this.exchangeMem[obs].fill(0);
  }

  private pushHistory(actorAbs: number, actionId: number, targetAbs: number, outcome: OutcomeFlag) {
    this.history.push({ actorAbs, actionId, targetAbs, outcome });
    if (this.history.length > HISTORY_LEN) this.history.shift();
  }

  /** Record returned cards when a bot finishes an exchange. */
  recordExchangeReturned(playerId: string, returnedCards: CoupCard[]) {
    const pidx = this.idToIdx.get(playerId);
    if (pidx === undefined) return;
    this.clearAllExchangeMem();
    for (const c of returnedCards) this.exchangeMem[pidx][COUP_TO_IDX[c]] += 1;
  }

  /** Update memory & history from engine events and the resulting GameState. */
  onEvents(state: GameState, events: GameEvent[]) {
    if (this.n !== state.players.length || !this.idToIdx.has(state.players[0]?.id ?? '')) {
      this.reset(state);
    }

    for (const ev of events) {
      switch (ev.type) {
        case 'declare': {
          const actorIdx = this.idToIdx.get(ev.action.actor);
          if (actorIdx === undefined) break;
          const targetIdx = ev.action.target !== undefined ? (this.idToIdx.get(ev.action.target) ?? -1) : -1;
          const actionId = encodeActionDecl(ev.action, actorIdx, this.idToIdx, this.n);
          this.lastAction = { actorAbs: actorIdx, actionId, targetAbs: targetIdx };
          break;
        }
        case 'fizzle': {
          if (this.lastAction) {
            this.pushHistory(this.lastAction.actorAbs, this.lastAction.actionId, this.lastAction.targetAbs, OutcomeFlag.FIZZLED);
          }
          break;
        }
        case 'challenge': {
          const chIdx = this.idToIdx.get(ev.challenger);
          const tgtIdx = this.idToIdx.get(ev.challenged);
          if (chIdx !== undefined && tgtIdx !== undefined) {
            this.pushHistory(
              chIdx,
              Action.CHALLENGE,
              tgtIdx,
              ev.success ? OutcomeFlag.CHALLENGE_WON : OutcomeFlag.CHALLENGE_LOST,
            );
          }
          break;
        }
        case 'block': {
          const blkIdx = this.idToIdx.get(ev.blocker);
          const actorIdx = this.lastAction?.actorAbs ?? -1;
          const blkAct = CARD_TO_BLOCK_ACTION[COUP_TO_IDX[ev.claim]] ?? Action.PASS;
          if (blkIdx !== undefined) {
            this.pushHistory(blkIdx, blkAct, actorIdx, OutcomeFlag.BLOCKED);
          }
          break;
        }
        case 'reveal': {
          const pidx = this.idToIdx.get(ev.player);
          if (pidx !== undefined) this.clearPriestOf(pidx);
          break;
        }
        case 'swapCard': {
          const pidx = this.idToIdx.get(ev.player);
          if (pidx !== undefined) this.clearPriestOf(pidx);
          this.clearAllExchangeMem();
          break;
        }
        case 'coinDrop':
        case 'coinTransfer':
        case 'royalBought':
        case 'handmaidOn': {
          if (this.lastAction) {
            this.pushHistory(this.lastAction.actorAbs, this.lastAction.actionId, this.lastAction.targetAbs, OutcomeFlag.SUCCEEDED);
            this.lastAction = null;
          }
          break;
        }
        case 'royalUsed': {
          const actorIdx = this.idToIdx.get(ev.player);
          const tgtIdx = ev.target !== undefined ? (this.idToIdx.get(ev.target) ?? -1) : -1;
          if (ev.card === 'King') {
            if (actorIdx !== undefined) this.clearPriestOf(actorIdx);
            if (tgtIdx >= 0) this.clearPriestOf(tgtIdx);
          } else if (ev.card === 'Prince' && tgtIdx >= 0) {
            this.clearPriestOf(tgtIdx);
            this.clearAllExchangeMem();
            // Track if target's own card was trashed (target knows what they lost)
            const prev = this.prevHands.get(ev.target!);
            const curP = state.players[tgtIdx];
            if (prev && curP) {
              const cur = curP.influence.filter((i) => !i.revealed).map((i) => i.card);
              // Find card in prev not matched in cur
              const curCopy = [...cur];
              for (const c of prev) {
                const idx = curCopy.indexOf(c);
                if (idx >= 0) curCopy.splice(idx, 1);
                else this.knownTrashed[tgtIdx][COUP_TO_IDX[c]] += 1;
              }
            }
          }
          if (this.lastAction && ev.card !== 'Handmaid') {
            this.pushHistory(this.lastAction.actorAbs, this.lastAction.actionId, this.lastAction.targetAbs, OutcomeFlag.SUCCEEDED);
            this.lastAction = null;
          }
          break;
        }
        case 'cardMove': {
          if (ev.from === 'court' && ev.kind === 'coup') {
            const pidx = this.idToIdx.get(ev.to);
            if (pidx !== undefined) this.clearPriestOf(pidx);
            if (this.lastAction) {
              this.pushHistory(this.lastAction.actorAbs, this.lastAction.actionId, this.lastAction.targetAbs, OutcomeFlag.SUCCEEDED);
              this.lastAction = null;
            }
          } else if (ev.to === 'court' && ev.kind === 'coup') {
            // Someone returned cards to court deck -> invalidates other players' exchangeMem
            const pidx = this.idToIdx.get(ev.from);
            for (let obs = 0; obs < this.n; obs++) {
              if (obs !== pidx) this.exchangeMem[obs].fill(0);
            }
          }
          break;
        }
      }
    }

    // Record private Priest inspection memory for the inspecting player
    if (state.phase.kind === 'priest') {
      const aIdx = this.idToIdx.get(state.phase.actor);
      const tIdx = this.idToIdx.get(state.phase.target);
      if (aIdx !== undefined && tIdx !== undefined) {
        this.priestMem[aIdx][tIdx].fill(0);
        for (const card of state.phase.seen) {
          this.priestMem[aIdx][tIdx][COUP_TO_IDX[card]] += 1;
        }
      }
    }

    this.snapshotHands(state);
  }

  /** Build the 129-dim observation, (20x4) history, and 62-dim legal action mask for a player. */
  observe(state: GameState, playerId: string, exchangeKept: number[] = []): BotObservation {
    const pidx = this.idToIdx.get(playerId) ?? state.players.findIndex((p) => p.id === playerId);
    const p = state.players[pidx];
    const n = state.players.length;

    const vec = new Float32Array(OBS_DIM);
    let pos = 0;

    // 1. Private state (30): own_coup(5) + own_royal(5) + priest_memory(4*5=20)
    const ownCounts = new Float32Array(NUM_COUP);
    for (const inf of p.influence) {
      if (!inf.revealed) {
        const ci = COUP_TO_IDX[inf.card];
        vec[pos + ci] += 0.5;
        ownCounts[ci] += 1;
      }
    }
    pos += NUM_COUP;
    for (const r of p.royal) vec[pos + ROYAL_TO_IDX[r]] = 1.0;
    pos += NUM_ROYAL;
    for (let relT = 1; relT < MAX_PLAYERS; relT++) {
      if (relT < n) {
        const tIdx = relToAbs(pidx, relT, n);
        const pm = this.priestMem[pidx][tIdx];
        for (let c = 0; c < NUM_COUP; c++) vec[pos + c] = pm[c] * 0.5;
      }
      pos += NUM_COUP;
    }

    // 2. Public players (5 * 6 = 30)
    for (let rel = 0; rel < MAX_PLAYERS; rel++) {
      if (rel < n) {
        const pl = state.players[relToAbs(pidx, rel, n)];
        const hiddenCnt = pl.influence.filter((i) => !i.revealed).length;
        vec[pos + 0] = pl.alive ? 1.0 : 0.0;
        vec[pos + 1] = 1.0; // is_active
        vec[pos + 2] = pl.coins / COIN_CAP;
        vec[pos + 3] = hiddenCnt / 2.0;
        vec[pos + 4] = pl.royal.length / NUM_ROYAL;
        vec[pos + 5] = pl.handmaid ? 1.0 : 0.0;
      }
      pos += 6;
    }

    // 3. Public table (17)
    const revCounts = new Float32Array(NUM_COUP);
    for (const pl of state.players) {
      for (const inf of pl.influence) {
        if (inf.revealed) {
          const ci = COUP_TO_IDX[inf.card];
          vec[pos + ci] += 1.0 / 3.0;
          revCounts[ci] += 1;
        }
      }
    }
    pos += NUM_COUP;
    for (let c = 0; c < NUM_COUP; c++) {
      vec[pos + c] = state.copies[COUP_CARDS_ORDER[c]] / 3.0;
    }
    pos += NUM_COUP;
    for (const pl of state.players) {
      for (const r of pl.royalUsed) vec[pos + ROYAL_TO_IDX[r]] = 1.0;
    }
    pos += NUM_ROYAL;
    vec[pos] = state.royalDeck.length / NUM_ROYAL;
    vec[pos + 1] = Math.min(1.0, state.trash / 10.0);
    pos += 2;

    // 4. Phase context (6 + 5 + 10 + 5 + 5 = 31)
    const phaseKind = this.mapPhaseKind(state);
    vec[pos + phaseKind] = 1.0;
    pos += 6;

    if (state.ctx) {
      const aIdx = this.idToIdx.get(state.ctx.action.actor);
      if (aIdx !== undefined) vec[pos + absToRel(pidx, aIdx, n)] = 1.0;
    }
    pos += MAX_PLAYERS;

    if (state.ctx) {
      vec[pos + ACTION_TYPE_TO_PENDING[state.ctx.action.type]] = 1.0;
    } else {
      vec[pos + PendingActionType.NONE] = 1.0;
    }
    pos += 10;

    if (state.ctx?.action.target) {
      const tIdx = this.idToIdx.get(state.ctx.action.target);
      if (tIdx !== undefined) vec[pos + absToRel(pidx, tIdx, n)] = 1.0;
    }
    pos += MAX_PLAYERS;

    if (state.phase.kind === 'exchange' && state.phase.player === playerId) {
      const pool = this.exchangePoolCards(state, p);
      const rem = [...pool];
      for (const k of exchangeKept) {
        const idx = rem.indexOf(k);
        if (idx >= 0) rem.splice(idx, 1);
      }
      for (const c of rem) vec[pos + c] += 1.0 / 3.0;
    }
    pos += NUM_COUP;

    // 5. Card-counting & deduction features (5 + 5 + 5 + 5 + 1 = 21)
    const exMem = this.exchangeMem[pidx];
    for (let c = 0; c < NUM_COUP; c++) vec[pos + c] = exMem[c] / 3.0;
    pos += NUM_COUP;

    const priestAll = new Float32Array(NUM_COUP);
    for (let t = 0; t < n; t++) {
      for (let c = 0; c < NUM_COUP; c++) priestAll[c] += this.priestMem[pidx][t][c];
    }
    for (let c = 0; c < NUM_COUP; c++) {
      const acc = ownCounts[c] + revCounts[c] + priestAll[c] + exMem[c] + this.knownTrashed[pidx][c];
      const unacc = Math.max(0, state.copies[COUP_CARDS_ORDER[c]] - acc);
      vec[pos + c] = unacc / 3.0;
    }
    pos += NUM_COUP;

    let claimedCard = -1;
    let claimerAbs: number | null = null;
    if (state.ctx) {
      if (phaseKind === PhaseKind.REACTION_CHALLENGE) {
        claimedCard = CLAIM_FOR_ACTION[state.ctx.action.type] ?? -1;
        claimerAbs = this.idToIdx.get(state.ctx.action.actor) ?? null;
      } else if (phaseKind === PhaseKind.REACTION_CHALLENGE_BLOCK) {
        claimedCard = state.ctx.blockClaim ? COUP_TO_IDX[state.ctx.blockClaim] : -1;
        claimerAbs = state.ctx.blocker ? (this.idToIdx.get(state.ctx.blocker) ?? null) : null;
      }
    }
    if (claimedCard >= 0) vec[pos + claimedCard] = 1.0;
    pos += NUM_COUP;
    if (claimerAbs !== null) vec[pos + absToRel(pidx, claimerAbs, n)] = 1.0;
    pos += MAX_PLAYERS;

    let guaranteedBluff = 0.0;
    if (claimedCard >= 0 && claimerAbs !== null && claimerAbs !== pidx) {
      const claimerHiddenCnt = state.players[claimerAbs].influence.filter((i) => !i.revealed).length;
      const priestClaimer = this.priestMem[pidx][claimerAbs];
      let priestClaimerSum = 0;
      for (let c = 0; c < NUM_COUP; c++) priestClaimerSum += priestClaimer[c];
      if (claimerHiddenCnt > 0 && Math.round(priestClaimerSum) >= claimerHiddenCnt) {
        if (priestClaimer[claimedCard] < 0.5) guaranteedBluff = 1.0;
      } else {
        const priestOthers = priestAll[claimedCard] - priestClaimer[claimedCard];
        const accountedOutside =
          ownCounts[claimedCard] +
          revCounts[claimedCard] +
          priestOthers +
          exMem[claimedCard] +
          this.knownTrashed[pidx][claimedCard];
        if (accountedOutside >= state.copies[COUP_CARDS_ORDER[claimedCard]]) {
          guaranteedBluff = 1.0;
        }
      }
    }
    vec[pos] = guaranteedBluff;

    // Ego-centric history buffer (HISTORY_LEN * 4)
    const history = new Float32Array(HISTORY_LEN * HISTORY_FEAT_DIM);
    const offset = HISTORY_LEN - this.history.length;
    for (let i = 0; i < this.history.length; i++) {
      const h = this.history[i];
      const aRel = absToRel(pidx, h.actorAbs, n);
      const tRel = h.targetAbs < 0 ? -1 : absToRel(pidx, h.targetAbs, n);
      const base = (offset + i) * HISTORY_FEAT_DIM;
      history[base + 0] = (aRel + 1) / MAX_PLAYERS;
      history[base + 1] = (h.actionId + 1) / NUM_ACTIONS;
      history[base + 2] = (tRel + 1) / MAX_PLAYERS;
      history[base + 3] = (h.outcome + 1) / 6.0;
    }

    const actionMask = this.computeActionMask(state, pidx, exchangeKept);
    return { obs: vec, history, actionMask };
  }

  private mapPhaseKind(state: GameState): PhaseKind {
    switch (state.phase.kind) {
      case 'action': return PhaseKind.MAIN_TURN;
      case 'react': return state.phase.canChallenge ? PhaseKind.REACTION_CHALLENGE : PhaseKind.REACTION_BLOCK;
      case 'challengeBlock': return PhaseKind.REACTION_CHALLENGE_BLOCK;
      case 'lose': return PhaseKind.RESOLVE_LOSE_INFLUENCE;
      case 'exchange': return PhaseKind.RESOLVE_AMBASSADOR;
      default: return PhaseKind.MAIN_TURN;
    }
  }

  private exchangePoolCards(state: GameState, p: GameState['players'][number]): number[] {
    if (state.phase.kind !== 'exchange') return [];
    const hidden = p.influence.filter((i) => !i.revealed).map((i) => COUP_TO_IDX[i.card]);
    const offered = state.phase.offered.map((c) => COUP_TO_IDX[c]);
    return [...hidden, ...offered];
  }

  private computeActionMask(state: GameState, pidx: number, exchangeKept: number[]): Uint8Array {
    const mask = new Uint8Array(NUM_ACTIONS);
    const p = state.players[pidx];
    const n = state.players.length;
    const ph = state.phase;

    if (ph.kind === 'action') {
      const canGain = p.coins < COIN_CAP;
      if (canGain) {
        mask[Action.INCOME] = 1;
        mask[Action.FOREIGN_AID] = 1;
        mask[Action.TAX] = 1;
      }
      mask[Action.EXCHANGE] = 1;
      if (p.coins >= ROYAL_COST && state.royalDeck.length > 0) mask[Action.BUY_ROYAL] = 1;

      for (let relT = 1; relT < n; relT++) {
        const t = state.players[relToAbs(pidx, relT, n)];
        if (!t.alive) continue;
        if (p.coins >= COUP_COST) mask[Action.COUP_BASE + relT - 1] = 1;
        if (p.coins >= ASSASSINATE_COST) mask[Action.ASSASSINATE_BASE + relT - 1] = 1;
        if (canGain && t.coins >= 2) mask[Action.STEAL_BASE + relT - 1] = 1;
      }

      const held = new Set(p.royal);
      if (held.has('Handmaid')) mask[Action.ROYAL_HANDMAID] = 1;
      if (held.has('Prince')) {
        mask[Action.ROYAL_PRINCE_SELF] = 1;
        for (let relT = 1; relT < n; relT++) {
          if (state.players[relToAbs(pidx, relT, n)].alive) mask[Action.ROYAL_PRINCE_BASE + relT - 1] = 1;
        }
      }
      if (held.has('Priest')) {
        for (let relT = 1; relT < n; relT++) {
          if (state.players[relToAbs(pidx, relT, n)].alive) mask[Action.ROYAL_PRIEST_BASE + relT - 1] = 1;
        }
      }
      if (held.has('King')) {
        for (let relT = 1; relT < n; relT++) {
          if (state.players[relToAbs(pidx, relT, n)].alive) mask[Action.ROYAL_KING_BASE + relT - 1] = 1;
        }
      }
      if (held.has('Guard')) {
        for (let relT = 1; relT < n; relT++) {
          if (state.players[relToAbs(pidx, relT, n)].alive) {
            const base = Action.ROYAL_GUARD_BASE + (relT - 1) * NUM_COUP;
            for (let c = 0; c < NUM_COUP; c++) mask[base + c] = 1;
          }
        }
      }
    } else if (ph.kind === 'react') {
      mask[Action.PASS] = 1;
      if (ph.canChallenge) mask[Action.CHALLENGE] = 1;
      for (const blk of ph.blockOptions) mask[CARD_TO_BLOCK_ACTION[COUP_TO_IDX[blk]]] = 1;
    } else if (ph.kind === 'challengeBlock') {
      mask[Action.PASS] = 1;
      mask[Action.CHALLENGE] = 1;
    } else if (ph.kind === 'lose') {
      for (const inf of p.influence) {
        if (!inf.revealed) mask[Action.CHOOSE_CARD_BASE + COUP_TO_IDX[inf.card]] = 1;
      }
    } else if (ph.kind === 'exchange') {
      const rem = this.exchangePoolCards(state, p);
      for (const k of exchangeKept) {
        const idx = rem.indexOf(k);
        if (idx >= 0) rem.splice(idx, 1);
      }
      for (const c of rem) mask[Action.CHOOSE_CARD_BASE + c] = 1;
    } else {
      mask[Action.PASS] = 1;
    }
    return mask;
  }

  /** Convert a discrete RL action (0..61) into an engine Command (non-exchange phases). */
  decodeCommand(state: GameState, playerId: string, actionId: number, rng: () => number = Math.random): Command {
    const pidx = this.idToIdx.get(playerId) ?? state.players.findIndex((p) => p.id === playerId);
    const n = state.players.length;
    const p = state.players[pidx];
    const targetOf = (relT: number) => state.players[relToAbs(pidx, relT, n)].id;

    if (state.phase.kind === 'lose') {
      const card = COUP_CARDS_ORDER[actionId - Action.CHOOSE_CARD_BASE];
      const slot = p.influence.findIndex((i) => !i.revealed && i.card === card);
      const fallback = p.influence.findIndex((i) => !i.revealed);
      return { type: 'lose', player: playerId, index: slot >= 0 ? slot : fallback };
    }

    if (actionId === Action.PASS) return { type: 'pass', player: playerId };
    if (actionId === Action.CHALLENGE) return { type: 'challenge', player: playerId };
    if (actionId in BLOCK_ACTION_TO_CARD) {
      return { type: 'block', player: playerId, as: COUP_CARDS_ORDER[BLOCK_ACTION_TO_CARD[actionId]] };
    }

    if (actionId === Action.INCOME) return { type: 'action', player: playerId, action: { type: 'income' } };
    if (actionId === Action.FOREIGN_AID) return { type: 'action', player: playerId, action: { type: 'foreignAid' } };
    if (actionId === Action.TAX) return { type: 'action', player: playerId, action: { type: 'tax' } };
    if (actionId === Action.EXCHANGE) return { type: 'action', player: playerId, action: { type: 'exchange' } };
    if (actionId === Action.BUY_ROYAL) {
      const pick = Math.floor(rng() * Math.max(1, state.royalDeck.length));
      return { type: 'action', player: playerId, action: { type: 'buyRoyal', pick } };
    }
    if (actionId >= Action.COUP_BASE && actionId < Action.ASSASSINATE_BASE) {
      return { type: 'action', player: playerId, action: { type: 'coup', target: targetOf(actionId - Action.COUP_BASE + 1) } };
    }
    if (actionId >= Action.ASSASSINATE_BASE && actionId < Action.STEAL_BASE) {
      return { type: 'action', player: playerId, action: { type: 'assassinate', target: targetOf(actionId - Action.ASSASSINATE_BASE + 1) } };
    }
    if (actionId >= Action.STEAL_BASE && actionId < Action.ROYAL_HANDMAID) {
      return { type: 'action', player: playerId, action: { type: 'steal', target: targetOf(actionId - Action.STEAL_BASE + 1) } };
    }
    if (actionId === Action.ROYAL_HANDMAID) {
      return { type: 'action', player: playerId, action: { type: 'useRoyal', royal: 'Handmaid' } };
    }
    if (actionId === Action.ROYAL_PRINCE_SELF) {
      return { type: 'action', player: playerId, action: { type: 'useRoyal', royal: 'Prince', target: playerId } };
    }
    if (actionId >= Action.ROYAL_PRINCE_BASE && actionId < Action.ROYAL_PRIEST_BASE) {
      return {
        type: 'action',
        player: playerId,
        action: { type: 'useRoyal', royal: 'Prince', target: targetOf(actionId - Action.ROYAL_PRINCE_BASE + 1) },
      };
    }
    if (actionId >= Action.ROYAL_PRIEST_BASE && actionId < Action.ROYAL_KING_BASE) {
      return {
        type: 'action',
        player: playerId,
        action: { type: 'useRoyal', royal: 'Priest', target: targetOf(actionId - Action.ROYAL_PRIEST_BASE + 1) },
      };
    }
    if (actionId >= Action.ROYAL_KING_BASE && actionId < Action.ROYAL_GUARD_BASE) {
      return {
        type: 'action',
        player: playerId,
        action: { type: 'useRoyal', royal: 'King', target: targetOf(actionId - Action.ROYAL_KING_BASE + 1) },
      };
    }
    const [relT, guessIdx] = decodeGuardAction(actionId);
    return {
      type: 'action',
      player: playerId,
      action: { type: 'useRoyal', royal: 'Guard', target: targetOf(relT), guess: COUP_CARDS_ORDER[guessIdx] },
    };
  }
}
