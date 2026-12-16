import type { CoupCard, RoyalCard } from '@coup-royal/engine';

export type AnyCard = CoupCard | RoyalCard;

export const CARD_META: Record<AnyCard, { type: 'Character (Coup)' | 'Royal'; desc: string }> = {
  Duke:       { type: 'Character (Coup)', desc: 'Tax (+3 coins) · Blocks Foreign Aid' },
  Assassin:   { type: 'Character (Coup)', desc: 'Assassinate (3 coins)' },
  Captain:    { type: 'Character (Coup)', desc: 'Steal (2 coins) · Blocks Steal' },
  Ambassador: { type: 'Character (Coup)', desc: 'Exchange 2 cards · Blocks Steal' },
  Contessa:   { type: 'Character (Coup)', desc: 'Blocks Assassinate' },
  Guard:      { type: 'Royal', desc: 'Guess a target’s character to eliminate it' },
  Priest:     { type: 'Royal', desc: 'Privately inspect a target’s hidden cards' },
  Handmaid:   { type: 'Royal', desc: 'Immune until your next turn' },
  Prince:     { type: 'Royal', desc: 'Force target (or self) to trash 1 card & draw' },
  King:       { type: 'Royal', desc: 'Swap hidden cards with a target' },
};

export function slimeSVG(c: string, cls = 'slime-svg'): string {
  return `<svg class="${cls}" viewBox="0 0 16 14" shape-rendering="crispEdges">
  <g fill="${c}">
    <rect x="5" y="1" width="6" height="1"/><rect x="3" y="2" width="10" height="1"/>
    <rect x="2" y="3" width="12" height="9"/><rect x="1" y="9" width="14" height="3"/>
    <rect x="2" y="12" width="12" height="1"/>
  </g>
  <g fill="#2B2B2B">
    <rect x="5" y="6" width="2" height="3"/><rect x="10" y="6" width="2" height="3"/>
  </g>
  <rect x="3" y="3" width="2" height="1" fill="#fff" opacity=".65"/>
</svg>`;
}

const CARD_ARTS: Record<AnyCard, string> = {
  Duke: `<rect x="3" y="10" width="10" height="4" fill="#E0B13C"/><rect x="3" y="6" width="2" height="4" fill="#E0B13C"/><rect x="7" y="5" width="2" height="5" fill="#E0B13C"/><rect x="11" y="6" width="2" height="4" fill="#E0B13C"/><rect x="4" y="11" width="2" height="2" fill="#8B3A8B"/><rect x="10" y="11" width="2" height="2" fill="#8B3A8B"/><rect x="2" y="15" width="12" height="2" fill="#6E2C6E"/>`,
  Assassin: `<rect x="11" y="3" width="2" height="3" fill="#B0BEC5"/><rect x="9" y="5" width="3" height="3" fill="#90A4AE"/><rect x="7" y="7" width="3" height="3" fill="#78909C"/><rect x="5" y="9" width="3" height="3" fill="#546E7A"/><rect x="3" y="11" width="5" height="2" fill="#3A3A3A"/><rect x="3" y="13" width="2" height="3" fill="#6D4C41"/>`,
  Captain: `<rect x="7" y="3" width="2" height="12" fill="#2B5C8F"/><rect x="5" y="4" width="6" height="2" fill="#2B5C8F"/><rect x="4" y="12" width="8" height="2" fill="#2B5C8F"/><rect x="3" y="10" width="2" height="3" fill="#2B5C8F"/><rect x="11" y="10" width="2" height="3" fill="#2B5C8F"/><rect x="7" y="2" width="2" height="1" fill="#E0B13C"/>`,
  Ambassador: `<rect x="4" y="4" width="8" height="10" fill="#7FB873"/><rect x="3" y="4" width="10" height="2" fill="#4E8A44"/><rect x="3" y="13" width="10" height="2" fill="#4E8A44"/><rect x="6" y="7" width="4" height="1" fill="#FBFBF8"/><rect x="6" y="9" width="4" height="1" fill="#FBFBF8"/><rect x="6" y="11" width="3" height="1" fill="#FBFBF8"/>`,
  Contessa: `<rect x="4" y="6" width="3" height="3" fill="#C8372D"/><rect x="9" y="6" width="3" height="3" fill="#C8372D"/><rect x="3" y="7" width="10" height="4" fill="#C8372D"/><rect x="4" y="11" width="8" height="2" fill="#C8372D"/><rect x="6" y="13" width="4" height="2" fill="#C8372D"/><rect x="7" y="15" width="2" height="1" fill="#C8372D"/><rect x="5" y="7" width="2" height="1" fill="#FFCDD2"/>`,
  Guard: `<rect x="7" y="2" width="2" height="4" fill="#ECEFF1"/><rect x="6" y="4" width="4" height="2" fill="#CFD8DC"/><rect x="7" y="6" width="2" height="11" fill="#6D4C41"/><rect x="5" y="6" width="6" height="1" fill="#E0B13C"/>`,
  Priest: `<rect x="3" y="7" width="10" height="5" fill="#FBFBF8" stroke="#3A3A3A" stroke-width="1"/><rect x="6" y="8" width="4" height="3" fill="#2A8682"/><rect x="7" y="9" width="2" height="1" fill="#1A2424"/><rect x="7" y="3" width="2" height="2" fill="#E0B13C"/>`,
  Handmaid: `<rect x="4" y="4" width="8" height="8" fill="#4FC3F7" stroke="#2382A8" stroke-width="1"/><rect x="5" y="12" width="6" height="2" fill="#4FC3F7"/><rect x="7" y="14" width="2" height="2" fill="#2382A8"/><rect x="6" y="6" width="4" height="4" fill="#E1F5FE"/>`,
  Prince: `<rect x="7" y="3" width="2" height="3" fill="#FF7043"/><rect x="5" y="6" width="6" height="5" fill="#FF5722"/><rect x="6" y="7" width="4" height="4" fill="#FFCA28"/><rect x="4" y="12" width="8" height="3" fill="#4E342E"/>`,
  King: `<rect x="2" y="9" width="12" height="5" fill="#E0B13C" stroke="#3A3A3A" stroke-width=".7"/><rect x="2" y="5" width="2" height="4" fill="#E0B13C"/><rect x="7" y="3" width="2" height="6" fill="#E0B13C"/><rect x="12" y="5" width="2" height="4" fill="#E0B13C"/><rect x="4" y="10" width="2" height="2" fill="#C8372D"/><rect x="10" y="10" width="2" height="2" fill="#2A8682"/>`,
};

export function cardArtSVG(name: AnyCard): string {
  return `<svg viewBox="0 0 16 19" shape-rendering="crispEdges">${CARD_ARTS[name] || ''}</svg>`;
}

export function townSceneSVG(): string {
  let s = '<rect width="200" height="36" fill="#CFE6EA"/>';
  const houses: [number, number, number, string][] = [
    [0, 32, 20, '#8CCFCB'], [32, 28, 16, '#EBCB6B'], [60, 36, 23, '#EE9C8B'],
    [96, 30, 17, '#9FB0E6'], [126, 34, 21, '#A6CF95'], [160, 40, 18, '#EBCB6B'],
  ];
  houses.forEach(([x, w, h, c]) => {
    const y = 36 - h;
    s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" stroke="#3A3A3A" stroke-width=".7"/><rect x="${x}" y="${y}" width="${w}" height="2.4" fill="#B9553F"/>`;
    for (let k = 0; k < Math.floor(w / 11); k++) {
      const wx = x + 4 + k * 10.5;
      s += `<rect x="${wx}" y="${y + 5}" width="5" height="5.5" fill="#2B5C66" stroke="#3A3A3A" stroke-width=".5"/><rect x="${wx - 1}" y="${y + 10.5}" width="7" height="1.3" fill="#3A3A3A"/>`;
    }
    s += `<path d="M${x + w / 2 - 3} 36v-6.5a3 3 0 0 1 6 0v6.5z" fill="#5B4636"/>`;
  });
  const by = (x: number) => 2 + 3.5 * Math.sin(Math.PI * (x % 50) / 50);
  const K = ['#E0705A', '#E0B13C', '#6C7FD6', '#6FB96A', '#F2A7C3'];
  let pts = '';
  for (let x = 0; x <= 200; x += 4) pts += `${x},${by(x).toFixed(1)} `;
  s += `<polyline points="${pts}" fill="none" stroke="#3A3A3A" stroke-width=".5"/>`;
  for (let k = 0; k < 33; k++) {
    const x = k * 6 + 3, y = by(x);
    s += `<polygon points="${x - 2.3},${y} ${x + 2.3},${y} ${x},${y + 3.8}" fill="${K[k % 5]}" stroke="#3A3A3A" stroke-width=".3"/>`;
  }
  return `<svg class="scene" viewBox="0 0 200 36">${s}</svg>`;
}

export const PALM_SVG = `<svg viewBox="0 0 24 34" shape-rendering="crispEdges"><rect x="11" y="12" width="3" height="22" fill="#8A6A44"/><g fill="#4E9A5A"><rect x="3" y="8" width="8" height="3"/><rect x="13" y="8" width="8" height="3"/><rect x="6" y="4" width="12" height="3"/><rect x="9" y="1" width="6" height="3"/><rect x="1" y="11" width="5" height="3"/><rect x="18" y="11" width="5" height="3"/></g><rect x="10" y="10" width="5" height="3" fill="#6FB96A"/></svg>`;

export const STALL_SVG = `<svg viewBox="0 0 48 40" shape-rendering="crispEdges">${[0, 1, 2, 3, 4, 5, 6, 7].map((k) => `<rect x="${2 + k * 5.5}" y="3" width="5.5" height="9" fill="${k % 2 ? '#FBFBF8' : '#E0705A'}"/>`).join('')}<rect x="2" y="12" width="44" height="2" fill="#3A3A3A"/><rect x="4" y="14" width="2" height="22" fill="#8A6A44"/><rect x="42" y="14" width="2" height="22" fill="#8A6A44"/><rect x="4" y="27" width="40" height="11" fill="#B98A58" stroke="#3A3A3A"/><circle cx="24" cy="21" r="5" fill="#E0B13C" stroke="#3A3A3A"/><rect x="21" y="19" width="6" height="4" fill="#B8892A"/></svg>`;

export function deckSVG(cardFill: string, cloth: string, diamond: string, empty = false): string {
  const cards = empty
    ? `<rect x="10" y="8" width="16" height="20" fill="none" stroke="#3A3A3A" stroke-width="1.4" stroke-dasharray="2 2" opacity=".5"/>`
    : `<rect x="9" y="8" width="18" height="24" fill="${cardFill}" stroke="#3A3A3A" stroke-width="1.5"/><rect x="11" y="5" width="18" height="24" fill="${cardFill}" stroke="#3A3A3A" stroke-width="1.5"/><rect x="16" y="12" width="7" height="7" fill="${diamond}" transform="rotate(45 19.5 15.5)"/>`;
  return `<svg viewBox="0 0 36 40" shape-rendering="crispEdges"><rect x="2" y="27" width="32" height="11" fill="${cloth}" stroke="#3A3A3A"/>${cards}</svg>`;
}

export const TRASH_BIN_SVG = `<svg class="trash-bin-svg" viewBox="0 0 36 34">
  <defs><clipPath id="binClip"><polygon points="6,10 30,10 28,31 8,31"/></clipPath></defs>
  <polygon points="6,10 30,10 28,31 8,31" fill="#FBFBF8"/>
  <g clip-path="url(#binClip)" stroke="#3A3A3A" stroke-width="1.6" fill="none">
    <path d="M2 14L34 34M-2 22L22 40M10 8L40 30M18 8L42 24M-6 30L14 42"/>
    <path d="M34 14L2 34M38 22L14 40M26 8L-4 30M18 8L-6 24M42 30L22 42"/>
  </g>
  <polygon points="6,10 30,10 28,31 8,31" fill="none" stroke="#3A3A3A" stroke-width="2.2" stroke-linejoin="round"/>
  <rect x="3" y="3" width="30" height="7" rx="1.5" fill="#E0705A" stroke="#3A3A3A" stroke-width="2.2"/>
</svg>`;

/* Mini icons for Visual Action Bubbles */
export const BUBBLE_ICONS = {
  bank: `<svg class="bi" viewBox="0 0 16 14" shape-rendering="crispEdges"><rect x="1" y="1" width="14" height="4" fill="#E0705A"/><rect x="3" y="1" width="2" height="4" fill="#FBFBF8"/><rect x="7" y="1" width="2" height="4" fill="#FBFBF8"/><rect x="11" y="1" width="2" height="4" fill="#FBFBF8"/><rect x="1" y="5" width="14" height="1" fill="#3A3A3A"/><rect x="2" y="6" width="1" height="6" fill="#8A6A44"/><rect x="13" y="6" width="1" height="6" fill="#8A6A44"/><rect x="2" y="9" width="12" height="4" fill="#B98A58" stroke="#3A3A3A" stroke-width="1"/></svg>`,
  coin: `<span class="bi-coin" aria-hidden="true"></span>`,
  whiteSword: `<svg class="bi" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect x="11" y="1" width="3" height="3" fill="#FBFBF8" stroke="#3A3A3A" stroke-width=".7"/><rect x="9" y="3" width="3" height="3" fill="#ECEFF1"/><rect x="7" y="5" width="3" height="3" fill="#FBFBF8"/><rect x="5" y="7" width="3" height="3" fill="#ECEFF1"/><rect x="3" y="9" width="5" height="2" fill="#E0B13C" stroke="#3A3A3A" stroke-width=".7"/><rect x="2" y="11" width="3" height="3" fill="#8A6A44" stroke="#3A3A3A" stroke-width=".7"/></svg>`,
  blackSword: `<svg class="bi" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect x="11" y="1" width="3" height="3" fill="#263238"/><rect x="9" y="3" width="3" height="3" fill="#37474F"/><rect x="7" y="5" width="3" height="3" fill="#263238"/><rect x="5" y="7" width="3" height="3" fill="#37474F"/><rect x="3" y="9" width="5" height="2" fill="#C8372D"/><rect x="2" y="11" width="3" height="3" fill="#1A1A1A"/></svg>`,
  begHand: `<svg class="bi" viewBox="0 0 16 14" shape-rendering="crispEdges"><rect x="2" y="8" width="11" height="3" fill="#F4C7A1" stroke="#3A3A3A" stroke-width=".8"/><rect x="10" y="6" width="4" height="3" fill="#F4C7A1" stroke="#3A3A3A" stroke-width=".8"/><rect x="4" y="6" width="2" height="2" fill="#F4C7A1"/><rect x="7" y="6" width="2" height="2" fill="#F4C7A1"/><rect x="1" y="7" width="2" height="4" fill="#2B5C8F"/></svg>`,
  swapArrows: `<svg class="bi" viewBox="0 0 16 14" shape-rendering="crispEdges"><rect x="3" y="3" width="8" height="2" fill="#2A8682"/><polygon points="10,1 14,4 10,7" fill="#2A8682"/><rect x="5" y="9" width="8" height="2" fill="#2A8682"/><polygon points="6,7 2,10 6,13" fill="#2A8682"/></svg>`,
  gun: `<svg class="bi" viewBox="0 0 16 14" shape-rendering="crispEdges"><rect x="2" y="4" width="11" height="3" fill="#455A64" stroke="#263238" stroke-width=".7"/><rect x="13" y="4" width="2" height="2" fill="#263238"/><rect x="4" y="7" width="3" height="5" fill="#6D4C41" stroke="#263238" stroke-width=".7"/><rect x="7" y="7" width="2" height="2" fill="#37474F"/></svg>`,
  eye: `<svg class="bi" viewBox="0 0 16 12" shape-rendering="crispEdges"><rect x="2" y="3" width="12" height="6" fill="#FBFBF8" stroke="#3A3A3A" stroke-width="1"/><rect x="6" y="4" width="4" height="4" fill="#2A8682"/><rect x="7" y="5" width="2" height="2" fill="#1A2424"/></svg>`,
  shield: `<svg class="bi" viewBox="0 0 14 16" shape-rendering="crispEdges"><rect x="2" y="2" width="10" height="8" fill="#4FC3F7" stroke="#2382A8" stroke-width="1"/><rect x="3" y="10" width="8" height="2" fill="#4FC3F7"/><rect x="5" y="12" width="4" height="2" fill="#2382A8"/><rect x="5" y="4" width="4" height="4" fill="#E1F5FE"/></svg>`,
  trash: `<svg class="bi" viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="3" rx="1" fill="#E0705A" stroke="#3A3A3A" stroke-width="1.2"/><polygon points="3.5,5 12.5,5 11.5,14 4.5,14" fill="#FBFBF8" stroke="#3A3A3A" stroke-width="1.2"/><path d="M4.5 7L11.5 13M11.5 7L4.5 13" stroke="#3A3A3A" stroke-width="1"/></svg>`,
};

export function miniCardHTML(name: AnyCard): string {
  const isR = CARD_META[name].type === 'Royal';
  return `<span class="bi-card${isR ? ' r' : ''}" title="${name}">${cardArtSVG(name)}</span>`;
}

export function miniCardBackHTML(isRoyal = false): string {
  return `<span class="bi-card back${isRoyal ? ' r' : ''}"></span>`;
}

export function miniSlimeHTML(color: string, name: string): string {
  return `<span class="bi-slime" title="${name}">${slimeSVG(color, 'bi-slime-svg')}</span>`;
}

export function miniCoinsHTML(count: number): string {
  return `<span class="bi-coins${count > 3 ? ' tight' : ''}">${Array.from({ length: count }, () => BUBBLE_ICONS.coin).join('')}</span>`;
}
