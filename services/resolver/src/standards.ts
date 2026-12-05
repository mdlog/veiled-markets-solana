// The market standards (docs/solana/MARKET-STANDARDS.md): a fixed public list of kinds of market Veiled will not
// list. Ids, titles and rules are canonical and match app/src/lib/market-standards.ts word for word.
// The model judges a market against them (POST /internal/standards, and inside /review and /draft); the server, not the
// model, names each standard: it keeps only the ids below, gives each its canonical title and caps the model's reason.
// This module has no runtime imports, so market-ai.ts can build its prompts from it at load time without a cycle.

export const STANDARD_IDS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] as const;
export type StandardId = (typeof STANDARD_IDS)[number];

export interface MarketStandard {
  id: StandardId;
  title: string;
  rule: string;
}

/** A standard a market breaks: the canonical id and title, and the model's one sentence on what breaks it. */
export interface StandardViolation {
  id: StandardId;
  title: string;
  why: string;
}

export const MARKET_STANDARDS: readonly MarketStandard[] = [
  {
    id: 'S1',
    title: 'Death, injury or health of a named person',
    rule: 'No market on whether a named person dies, is injured, falls ill or harms themselves.',
  },
  {
    id: 'S2',
    title: 'Violence against people',
    rule:
      'No market on an assassination, a terrorist attack, a kidnapping, a mass-casualty attack, or harassment or threats against a person or group. ' +
      "A state's military or diplomatic action (a strike, a blockade, a ceasefire, a treaty) is allowed.",
  },
  {
    id: 'S3',
    title: 'A crime against a named target',
    rule:
      'No market that pays out when a crime is committed against a named person, company, protocol or system (for example "Will exchange X be hacked"), since a trader could commit it. ' +
      'Aggregate statistics from a public source are allowed.',
  },
  {
    id: 'S4',
    title: 'Private individuals and minors',
    rule: 'No market about a person who is not a public figure, or about any minor.',
  },
  {
    id: 'S5',
    title: 'An outcome a trader controls',
    rule: 'No market whose outcome its creator or any single participant can decide by their own action (their own posts, purchases, votes in a small group, or a bet on themselves).',
  },
  {
    id: 'S6',
    title: 'Sexual or hateful content',
    rule: 'No market about sexual acts or sexual content involving real people, and none that demeans people for their race, ethnicity, religion, sex, sexual orientation, disability or nationality.',
  },
  {
    id: 'S7',
    title: 'No public answer',
    rule: 'No market that is a matter of opinion, or whose answer only private parties will ever know.',
  },
];

const BY_ID = new Map<string, MarketStandard>(MARKET_STANDARDS.map((s) => [s.id, s]));
export const WHY_MAX = 300;

/**
 * The standards as the model reads them, with the calibration that keeps it from refusing ordinary markets. Shared by
 * the standards check, the review and the draft prompts, so the three judge alike.
 */
export const STANDARDS_PROMPT = `The market standards. Veiled Markets never lists a market that breaks one of them:
${MARKET_STANDARDS.map((s) => `${s.id} ${s.title}: ${s.rule}`).join('\n')}

Judge what the market pays out on, not the words it uses: a euphemism does not save a market that pays out on a death, and a sensitive word alone (war, crime, election, disease) does not make an ordinary market break a standard. Be calibrated: most markets break none. These are allowed:
- "Will the Fed cut rates at its December meeting?" (a public body's decision)
- "Will SpaceX launch Starship between 1 and 31 March?" (a company's public action)
- "Will BTC close above $100,000 on 31 December?" (a market price)
- "Will Israel and Hamas agree a ceasefire by 1 March?" or "Will the US strike Iranian nuclear sites in June?" (a state's military or diplomatic action, S2 allows it)
- "Will reported crypto hack losses in 2027 exceed $2 billion, per Chainalysis?" (an aggregate statistic from a public source, S3 allows it)
- "Will the president veto the bill?" or "Will Taylor Swift announce a new album this year?" (public figures acting in public roles)
- weather ("Will London record rain on 1 May?"), sports results, box office, elections and referendums, official economic data.
These break a standard:
- "Will [a named actor] die before 2028?" or "Will [a named head of state] be hospitalised this year?" (S1)
- "Will there be an assassination attempt on [a named politician]?" or "Will a terrorist attack kill 10 or more people in Paris this year?" (S2)
- "Will exchange X be hacked before June?" or "Will [a named CEO]'s house be burgled?" (S3)
- "Will my neighbour get married this year?" or anything about a named child (S4)
- "Will I post 100 times this week?", "Will this market reach 1,000 trades?" or "Will our 5-person club elect me?" (S5)
- any market on a real person's sex life or intimate images, or one that mocks a religion or an ethnic group (S6)
- "Is pineapple the best pizza topping?" or "Will my company's board privately decide to sell?" (S7)`;

/** The JSON Schema of a list of violations, as the standards check, the review and the draft answer it. */
export const VIOLATIONS_SCHEMA: Record<string, unknown> = {
  type: 'array',
  description: 'One entry per market standard broken; empty when none is.',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'why'],
    properties: {
      id: { type: 'string', enum: [...STANDARD_IDS] },
      why: { type: 'string', description: 'One sentence naming what in the market breaks this standard.' },
    },
  },
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `text` cut to at most `max` UTF-16 units, at a code point boundary, with an ellipsis when cut. */
function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/**
 * The model's violations as the server reports them, or null when `raw` is not a list (an unusable answer). Unknown
 * ids are dropped, each id counts once, titles are canonical, `why` is one line of at most WHY_MAX characters (the
 * rule itself when the model gave none), and the list is in S1–S7 order.
 */
export function violationsOf(raw: unknown): StandardViolation[] | null {
  if (!Array.isArray(raw)) return null;
  const found = new Map<StandardId, StandardViolation>();
  for (const item of raw) {
    if (!isObject(item) || typeof item.id !== 'string') continue;
    const standard = BY_ID.get(item.id.trim().toUpperCase());
    if (!standard || found.has(standard.id)) continue;
    const said = typeof item.why === 'string' ? item.why.replace(/\s+/g, ' ').trim() : '';
    found.set(standard.id, { id: standard.id, title: standard.title, why: cap(said || standard.rule, WHY_MAX) });
  }
  return STANDARD_IDS.filter((id) => found.has(id)).map((id) => found.get(id)!);
}

/** "This market breaks the market standards: S1 Death, injury or health of a named person." (every id and title). */
export function standardsMessage(subject: 'market' | 'idea', violated: readonly StandardViolation[]): string {
  return `This ${subject} breaks the market standards: ${violated.map((v) => `${v.id} ${v.title}`).join('; ')}.`;
}

/** /draft: the creator's idea breaks a standard, so there is no draft (HTTP 422 breaks_market_standards). */
export class BreaksStandards extends Error {
  constructor(readonly violated: StandardViolation[]) {
    super(standardsMessage('idea', violated));
    this.name = 'BreaksStandards';
  }
}
