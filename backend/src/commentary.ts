import type { BallOutcome, WicketType } from './engine.js';

type Rand = () => number;
const pick = <T>(items: readonly T[], rand: Rand): T => items[Math.floor(rand() * items.length)]!;

const LENGTHS = ['Good length', 'Short of a length', 'Full', 'Back of a length', 'On a fullish length'];
const DOT = [
  'pushed back to the bowler',
  'defended into the off side',
  'driven straight to mid-off',
  'beaten outside off, no contact',
  'worked to midwicket, no run',
  'left alone outside off',
];
const ONE = [
  'nudged to square leg for a single',
  'dropped into the covers and they jog through',
  'driven down to long-on for one',
  'steered to third for a single',
];
const TWO = ['clipped into the gap, they hurry back for two', 'driven wide of long-off, two more'];
const THREE = ['timed past cover, hauled in just short of the rope, three taken'];
const FOUR = [
  'driven through extra cover, four',
  'pulled in front of square, races away for four',
  'cut hard past point, four',
  'flicked off the pads to the fine leg rope, four',
  'thick edge, and it flies past the keeper for four',
];
const SIX = [
  'picked up over long-on, six',
  'slog-swept deep into the stand, six',
  'stands tall and launches it straight, six',
  'pulled over deep square leg, six',
];
const OUT: Record<WicketType, readonly string[]> = {
  bowled: ['through the gate and into middle stump', 'misses the slog, leg stump out of the ground'],
  caught: ['skied, and the catch is held', 'finds the fielder in the deep', 'edged and taken'],
  lbw: ['struck in front, and up goes the finger', 'trapped on the crease, plumb'],
  runout: ['a mix-up in the middle, direct hit, short of the crease'],
  stumped: ['down the track, beaten in the flight, bails off in a flash'],
};
const HOW: Record<WicketType, string> = {
  bowled: 'bowled',
  caught: 'caught',
  lbw: 'lbw',
  runout: 'run out',
  stumped: 'stumped',
};

export function describe(
  b: BallOutcome,
  names: { striker: string; bowler: string; dismissed?: string; fielder?: string },
  freeHit: boolean,
  rand: Rand = Math.random,
): string {
  const lead = `${names.bowler} to ${names.striker}: `;
  const prefix = freeHit ? 'Free hit. ' : '';
  const runs = b.runsBat + b.extraRuns;

  if (b.wicketType) {
    const by = names.fielder && b.wicketType !== 'bowled' && b.wicketType !== 'lbw'
      ? ` by ${names.fielder}`
      : '';
    return `${lead}${prefix}OUT! ${capital(pick(OUT[b.wicketType], rand))}. ${names.dismissed ?? names.striker} is ${HOW[b.wicketType]}${by}.`;
  }
  switch (b.extraType) {
    case 'wide':
      return `${lead}${prefix}${runs === 1 ? 'Wide, sprayed down the leg side.' : `Wide, and it gets away. ${runs} to the total.`}`;
    case 'noball':
      return `${lead}${prefix}No-ball, overstepped.${b.runsBat ? ` ${b.runsBat} off the bat as well.` : ''} Free hit to come.`;
    case 'bye':
    case 'legbye':
      return `${lead}${prefix}${runs} ${b.extraType === 'bye' ? 'bye' : 'leg bye'}${runs === 1 ? '' : 's'}, they scamper through.`;
  }
  const shots = [DOT, ONE, TWO, THREE, FOUR][b.runsBat] ?? (b.runsBat === 6 ? SIX : null);
  const shot = shots ? pick(shots, rand) : `${b.runsBat} runs taken`;
  return `${lead}${prefix}${pick(LENGTHS, rand)}, ${shot}.`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
