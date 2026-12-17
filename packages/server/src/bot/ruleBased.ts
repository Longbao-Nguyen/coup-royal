/** Strategic RuleBasedAgent (persona='optimal'), ported faithfully from rl/coup_royal_rl/agents/base.py. */
import {
  Action,
  BLOCK_ACTION_TO_CARD,
  COUP_TO_IDX,
  NUM_COUP,
  OBS_CLAIMED_CARD_START,
  OBS_GUARANTEED_BLUFF,
  OBS_UNACCOUNTED_START,
  PendingActionType,
  PhaseKind,
  guardAction,
  type BotObservation,
} from './constants';

const CARD_VALUE = [1.0, 0.75, 0.85, 0.70, 0.80]; // Duke, Assassin, Captain, Ambassador, Contessa

// Optimal persona rates matching rl/coup_royal_rl/agents/base.py
const BLUFF_PROB = 0.18;
const CHALLENGE_PROB = 0.20;
const ROYAL_PREF = 0.30;

function argmaxSlice(v: Float32Array, start: number, len: number): number {
  let best = 0;
  let bestVal = v[start];
  for (let i = 1; i < len; i++) {
    if (v[start + i] > bestVal) {
      bestVal = v[start + i];
      best = i;
    }
  }
  return best;
}

function pickTarget(candidates: number[], v: Float32Array): number {
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const relT of candidates) {
    const base = 30 + relT * 6;
    const handmaidPen = v[base + 5] > 0.5 ? -100.0 : 0.0;
    const score = handmaidPen + v[base + 3] * 6.0 + v[base + 2] * 7.0;
    if (score > bestScore) {
      bestScore = score;
      best = relT;
    }
  }
  return best;
}

export function ruleBasedOptimalAct(
  o: BotObservation,
  deterministic = false,
  rng: () => number = Math.random,
): number {
  const v = o.obs;
  const mask = o.actionMask;
  const legal: number[] = [];
  for (let a = 0; a < mask.length; a++) if (mask[a]) legal.push(a);
  if (legal.length === 1) return legal[0];

  const ownCoup = Array.from({ length: NUM_COUP }, (_, i) => Math.round(v[i] * 2.0));
  const revealed = Array.from({ length: NUM_COUP }, (_, i) => Math.round(v[60 + i] * 3.0));
  const copies = Array.from({ length: NUM_COUP }, (_, i) => Math.round(v[65 + i] * 3.0));
  const phase = argmaxSlice(v, 77, 6);
  const pendingAt = argmaxSlice(v, 88, 10);

  // 1. Resolve lose influence / ambassador exchange
  if (phase === PhaseKind.RESOLVE_LOSE_INFLUENCE) {
    let best = legal[0];
    let minVal = CARD_VALUE[best - Action.CHOOSE_CARD_BASE];
    for (const a of legal) {
      const val = CARD_VALUE[a - Action.CHOOSE_CARD_BASE];
      if (val < minVal) {
        minVal = val;
        best = a;
      }
    }
    return best;
  }
  if (phase === PhaseKind.RESOLVE_AMBASSADOR) {
    let best = legal[0];
    let maxVal = CARD_VALUE[best - Action.CHOOSE_CARD_BASE];
    for (const a of legal) {
      const val = CARD_VALUE[a - Action.CHOOSE_CARD_BASE];
      if (val > maxVal) {
        maxVal = val;
        best = a;
      }
    }
    return best;
  }

  // 2. Reaction phases
  if (
    phase === PhaseKind.REACTION_CHALLENGE ||
    phase === PhaseKind.REACTION_BLOCK ||
    phase === PhaseKind.REACTION_CHALLENGE_BLOCK
  ) {
    if (mask[Action.CHALLENGE] && v[OBS_GUARANTEED_BLUFF] > 0.5) {
      return Action.CHALLENGE;
    }

    let claimedCard = -1;
    let claimSum = 0;
    for (let i = 0; i < NUM_COUP; i++) claimSum += v[OBS_CLAIMED_CARD_START + i];
    if (claimSum > 0.5) {
      claimedCard = argmaxSlice(v, OBS_CLAIMED_CARD_START, NUM_COUP);
    }

    // Block truthfully if we hold a blocker
    for (const [actStr, cardIdx] of Object.entries(BLOCK_ACTION_TO_CARD)) {
      const actId = Number(actStr);
      if (mask[actId] && ownCoup[cardIdx] > 0) return actId;
    }

    // Facing Assassinate on our last life: always block (Contessa bluff) or challenge
    const myCards = Math.round(v[30 + 3] * 2.0);
    if (pendingAt === PendingActionType.ASSASSINATE && myCards === 1) {
      if (mask[Action.BLOCK_CONTESSA]) return Action.BLOCK_CONTESSA;
      if (mask[Action.CHALLENGE]) return Action.CHALLENGE;
    }

    if (!deterministic) {
      const blockActs = Object.keys(BLOCK_ACTION_TO_CARD)
        .map(Number)
        .filter((a) => mask[a]);
      if (blockActs.length > 0 && rng() < BLUFF_PROB * 0.5) {
        return blockActs[Math.floor(rng() * blockActs.length)];
      }
      if (mask[Action.CHALLENGE]) {
        let cProb = CHALLENGE_PROB;
        if (claimedCard >= 0) {
          const unacc = Math.round(v[OBS_UNACCOUNTED_START + claimedCard] * 3.0);
          if (unacc <= 1) cProb = Math.min(0.85, cProb * 1.75);
        }
        if (rng() < cProb) return Action.CHALLENGE;
      }
    }

    return Action.PASS;
  }

  // 3. Main turn
  const myCoins = Math.round(v[30 + 2] * 7.0);

  // 3.1 Exact Guard kill using Priest memory
  for (let relT = 1; relT <= 4; relT++) {
    const pBase = 30 + relT * 6;
    if (v[pBase + 0] > 0.5 && v[pBase + 5] < 0.5) {
      const pmBase = 10 + (relT - 1) * NUM_COUP;
      for (let c = 0; c < NUM_COUP; c++) {
        if (Math.round(v[pmBase + c] * 2.0) > 0) {
          const ga = guardAction(relT, c);
          if (mask[ga]) return ga;
        }
      }
    }
  }

  // 3.2 Coup at 7 coins
  const coupTargets = [1, 2, 3, 4].filter((t) => mask[Action.COUP_BASE + t - 1] && v[30 + t * 6 + 5] < 0.5);
  if (coupTargets.length > 0) return Action.COUP_BASE + pickTarget(coupTargets, v) - 1;

  // 3.3 Use Royal cards smartly
  if (mask[Action.ROYAL_HANDMAID]) return Action.ROYAL_HANDMAID;

  const priestTargets = [1, 2, 3, 4].filter((t) => mask[Action.ROYAL_PRIEST_BASE + t - 1] && v[30 + t * 6 + 5] < 0.5);
  if (priestTargets.length > 0) return Action.ROYAL_PRIEST_BASE + pickTarget(priestTargets, v) - 1;

  const guardTargets = [1, 2, 3, 4].filter(
    (t) => v[30 + t * 6 + 0] > 0.5 && v[30 + t * 6 + 5] < 0.5 && mask[guardAction(t, 0)],
  );
  if (guardTargets.length > 0) {
    const t = pickTarget(guardTargets, v);
    let bestC = 0;
    let bestRem = -1;
    for (let c = 0; c < NUM_COUP; c++) {
      const rem = Math.max(0, copies[c] - revealed[c] - ownCoup[c]);
      if (rem > bestRem) {
        bestRem = rem;
        bestC = c;
      }
    }
    return guardAction(t, bestC);
  }

  const princeTargets = [1, 2, 3, 4].filter((t) => mask[Action.ROYAL_PRINCE_BASE + t - 1] && v[30 + t * 6 + 5] < 0.5);
  if (princeTargets.length > 0) return Action.ROYAL_PRINCE_BASE + pickTarget(princeTargets, v) - 1;

  const kingTargets = [1, 2, 3, 4].filter((t) => mask[Action.ROYAL_KING_BASE + t - 1] && v[30 + t * 6 + 5] < 0.5);
  let handVal = 0;
  for (let c = 0; c < NUM_COUP; c++) handVal += ownCoup[c] * CARD_VALUE[c];
  if (kingTargets.length > 0 && handVal < 1.5) return Action.ROYAL_KING_BASE + pickTarget(kingTargets, v) - 1;

  // 3.4 Assassinate
  const assTargets = [1, 2, 3, 4].filter((t) => mask[Action.ASSASSINATE_BASE + t - 1] && v[30 + t * 6 + 5] < 0.5);
  if (assTargets.length > 0 && (ownCoup[COUP_TO_IDX.Assassin] > 0 || (!deterministic && rng() < BLUFF_PROB * 0.6))) {
    return Action.ASSASSINATE_BASE + pickTarget(assTargets, v) - 1;
  }

  // 3.5 Buy Royal
  if (mask[Action.BUY_ROYAL] && !deterministic && rng() < ROYAL_PREF) {
    return Action.BUY_ROYAL;
  }

  // 3.6 Duke Tax
  if (mask[Action.TAX] && (ownCoup[COUP_TO_IDX.Duke] > 0 || (!deterministic && rng() < BLUFF_PROB))) {
    return Action.TAX;
  }

  // 3.7 Captain Steal
  const stealTargets = [1, 2, 3, 4].filter((t) => mask[Action.STEAL_BASE + t - 1] && v[30 + t * 6 + 5] < 0.5);
  if (stealTargets.length > 0 && (ownCoup[COUP_TO_IDX.Captain] > 0 || (!deterministic && rng() < BLUFF_PROB * 0.7))) {
    return Action.STEAL_BASE + pickTarget(stealTargets, v) - 1;
  }

  // 3.8 Ambassador Exchange
  if (mask[Action.EXCHANGE] && ownCoup[COUP_TO_IDX.Ambassador] > 0 && myCoins < 5) {
    if (!deterministic && rng() < 0.4) return Action.EXCHANGE;
  }

  // 3.9 Foreign Aid vs Income
  if (mask[Action.FOREIGN_AID] && (deterministic || rng() < 0.55)) return Action.FOREIGN_AID;
  if (mask[Action.INCOME]) return Action.INCOME;

  return legal[Math.floor(rng() * legal.length)];
}
