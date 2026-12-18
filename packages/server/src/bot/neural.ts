/** Pure TypeScript forward pass for RecurrentActorCritic (MLP + LayerNorm + SiLU + 1-layer GRU). */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HISTORY_LEN, type BotObservation } from './constants';

interface TensorMeta {
  name: string;
  shape: number[];
  offset: number;
  length: number;
}

interface WeightHeader {
  obs_dim: number;
  hidden_dim: number;
  gru_dim: number;
  hist_feat_dim: number;
  num_actions: number;
  tensors: TensorMeta[];
}

function linear(x: Float32Array, w: Float32Array, b: Float32Array, outDim: number): Float32Array {
  const inDim = x.length;
  const out = new Float32Array(outDim);
  for (let o = 0; o < outDim; o++) {
    let sum = b[o];
    const row = o * inDim;
    for (let i = 0; i < inDim; i++) sum += w[row + i] * x[i];
    out[o] = sum;
  }
  return out;
}

function layerNormSiLU(x: Float32Array, gamma: Float32Array, beta: Float32Array): Float32Array {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;

  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - mean;
    varSum += d * d;
  }
  const invStd = 1 / Math.sqrt(varSum / n + 1e-5);

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const y = (x[i] - mean) * invStd * gamma[i] + beta[i];
    out[i] = y / (1 + Math.exp(-y)); // SiLU
  }
  return out;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export class NeuralPolicy {
  readonly obsDim: number;
  readonly hiddenDim: number;
  readonly gruDim: number;
  readonly histFeatDim: number;
  readonly numActions: number;

  private obsW0: Float32Array;
  private obsB0: Float32Array;
  private obsLn0W: Float32Array;
  private obsLn0B: Float32Array;
  private obsW1: Float32Array;
  private obsB1: Float32Array;
  private obsLn1W: Float32Array;
  private obsLn1B: Float32Array;

  private gruWih: Float32Array;
  private gruWhh: Float32Array;
  private gruBih: Float32Array;
  private gruBhh: Float32Array;

  private trunkW: Float32Array;
  private trunkB: Float32Array;
  private trunkLnW: Float32Array;
  private trunkLnB: Float32Array;

  private polW: Float32Array;
  private polB: Float32Array;

  constructor(buf: Buffer) {
    const headerLen = buf.readUInt32LE(0);
    const header: WeightHeader = JSON.parse(buf.subarray(4, 4 + headerLen).toString('utf8'));
    this.obsDim = header.obs_dim;
    this.hiddenDim = header.hidden_dim;
    this.gruDim = header.gru_dim;
    this.histFeatDim = header.hist_feat_dim;
    this.numActions = header.num_actions;

    const dataStart = 4 + headerLen;
    const allFloats = new Float32Array(
      buf.buffer,
      buf.byteOffset + dataStart,
      (buf.byteLength - dataStart) / 4,
    );

    const byName = new Map<string, Float32Array>();
    for (const t of header.tensors) {
      byName.set(t.name, allFloats.subarray(t.offset, t.offset + t.length));
    }
    const get = (k: string) => {
      const v = byName.get(k);
      if (!v) throw new Error(`Missing tensor ${k}`);
      return v;
    };

    this.obsW0 = get('obs_encoder.0.weight');
    this.obsB0 = get('obs_encoder.0.bias');
    this.obsLn0W = get('obs_encoder.1.weight');
    this.obsLn0B = get('obs_encoder.1.bias');
    this.obsW1 = get('obs_encoder.3.weight');
    this.obsB1 = get('obs_encoder.3.bias');
    this.obsLn1W = get('obs_encoder.4.weight');
    this.obsLn1B = get('obs_encoder.4.bias');

    this.gruWih = get('hist_gru.weight_ih_l0');
    this.gruWhh = get('hist_gru.weight_hh_l0');
    this.gruBih = get('hist_gru.bias_ih_l0');
    this.gruBhh = get('hist_gru.bias_hh_l0');

    this.trunkW = get('trunk.0.weight');
    this.trunkB = get('trunk.0.bias');
    this.trunkLnW = get('trunk.1.weight');
    this.trunkLnB = get('trunk.1.bias');

    this.polW = get('policy_head.weight');
    this.polB = get('policy_head.bias');
  }

  private runGru(history: Float32Array): Float32Array {
    const H = this.gruDim;
    const I = this.histFeatDim;
    let h = new Float32Array(H);
    const nextH = new Float32Array(H);
    const gatesX = new Float32Array(3 * H);
    const gatesH = new Float32Array(3 * H);

    for (let t = 0; t < HISTORY_LEN; t++) {
      const xOff = t * I;
      for (let g = 0; g < 3 * H; g++) {
        let sx = this.gruBih[g];
        const wRowX = g * I;
        for (let i = 0; i < I; i++) sx += this.gruWih[wRowX + i] * history[xOff + i];
        gatesX[g] = sx;

        let sh = this.gruBhh[g];
        const wRowH = g * H;
        for (let j = 0; j < H; j++) sh += this.gruWhh[wRowH + j] * h[j];
        gatesH[g] = sh;
      }

      for (let j = 0; j < H; j++) {
        const r = sigmoid(gatesX[j] + gatesH[j]);
        const z = sigmoid(gatesX[H + j] + gatesH[H + j]);
        const n = Math.tanh(gatesX[2 * H + j] + r * gatesH[2 * H + j]);
        nextH[j] = (1 - z) * n + z * h[j];
      }
      h.set(nextH);
    }
    return h;
  }

  /** Compute masked policy logits matching PyTorch RecurrentActorCritic.forward(). */
  forwardLogits(obs: Float32Array, history: Float32Array, actionMask: Uint8Array): Float32Array {
    const x = obs.length > this.obsDim ? obs.subarray(0, this.obsDim) : obs;
    const o1 = layerNormSiLU(linear(x, this.obsW0, this.obsB0, this.hiddenDim), this.obsLn0W, this.obsLn0B);
    const o2 = layerNormSiLU(linear(o1, this.obsW1, this.obsB1, this.hiddenDim), this.obsLn1W, this.obsLn1B);
    const h = this.runGru(history);

    const cat = new Float32Array(this.hiddenDim + this.gruDim);
    cat.set(o2, 0);
    cat.set(h, this.hiddenDim);

    const feat = layerNormSiLU(linear(cat, this.trunkW, this.trunkB, this.hiddenDim), this.trunkLnW, this.trunkLnB);
    const logits = linear(feat, this.polW, this.polB, this.numActions);
    for (let a = 0; a < this.numActions; a++) {
      if (actionMask[a] === 0) logits[a] = -1e9;
    }
    return logits;
  }

  /** Sample an action from the masked categorical distribution (or argmax if deterministic). */
  act(o: BotObservation, deterministic = false, rng: () => number = Math.random): number {
    const logits = this.forwardLogits(o.obs, o.history, o.actionMask);
    if (deterministic) {
      let best = -1;
      let bestVal = -Infinity;
      for (let a = 0; a < this.numActions; a++) {
        if (o.actionMask[a] && logits[a] > bestVal) {
          bestVal = logits[a];
          best = a;
        }
      }
      return best;
    }

    let maxLogit = -Infinity;
    for (let a = 0; a < this.numActions; a++) {
      if (o.actionMask[a] && logits[a] > maxLogit) maxLogit = logits[a];
    }

    let sumExp = 0;
    const probs = new Float32Array(this.numActions);
    for (let a = 0; a < this.numActions; a++) {
      if (o.actionMask[a]) {
        const p = Math.exp(logits[a] - maxLogit);
        probs[a] = p;
        sumExp += p;
      }
    }

    let r = rng() * sumExp;
    let lastLegal = -1;
    for (let a = 0; a < this.numActions; a++) {
      if (!o.actionMask[a]) continue;
      lastLegal = a;
      r -= probs[a];
      if (r <= 0) return a;
    }
    return lastLegal;
  }

  static fromFile(filePath: string): NeuralPolicy {
    return new NeuralPolicy(readFileSync(filePath));
  }
}

const cache = new Map<string, NeuralPolicy>();
const HERE = dirname(fileURLToPath(import.meta.url));
const WEIGHTS_DIR = resolve(HERE, '../../weights');

export function getNeuralPolicy(kind: 'iql' | 'iql-ppo' | 'h-kl-ppo'): NeuralPolicy {
  const cached = cache.get(kind);
  if (cached) return cached;
  const filename =
    kind === 'iql' ? 'student_iql.bin' : kind === 'iql-ppo' ? 'hybrid_iql_ppo.bin' : 'h_kl_ppo.bin';
  const policy = NeuralPolicy.fromFile(resolve(WEIGHTS_DIR, filename));
  cache.set(kind, policy);
  return policy;
}
