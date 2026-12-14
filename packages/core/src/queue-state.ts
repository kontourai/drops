import type { Evidence } from './types.js';

export type PageState =
  | 'pre-queue'
  | 'waiting-room'
  | 'available'
  | 'sold-out'
  | 'not-yet'
  | 'cart'
  | 'checkout'
  | 'needs-person'
  | 'unknown';

export interface PageObservation {
  readonly url: string;
  readonly title?: string | null;
  /** Visible text of the page, e.g. from an accessibility snapshot. */
  readonly text: string;
}

export interface PageClassification {
  readonly state: PageState;
  /** True when it is now the person's move: buy, or clear a check only they can. */
  readonly personsTurn: boolean;
  readonly position: number | null;
  readonly peopleAhead: number | null;
  readonly waitMinutes: number | null;
  readonly evidence: readonly Evidence[];
  /** One plain sentence for a notification. */
  readonly headline: string;
}

interface Rule {
  readonly state: PageState;
  readonly url?: RegExp;
  readonly text?: RegExp;
}

// Order matters: the first state with a hit wins.
const RULES: readonly Rule[] = [
  { state: 'needs-person', text: /verify you are (a )?human|are you a robot|complete the (security )?check|captcha|access denied|unusual (traffic|activity)/i },
  { state: 'checkout', url: /\/checkouts?\b|\/checkout\b|checkout\.[a-z0-9-]+\.(com|net)/i },
  { state: 'checkout', text: /\b(contact information|shipping method|payment method|place (your )?order|pay now)\b/i },
  { state: 'pre-queue', text: /\b(sale|event|queue) (will )?(start|open|begin)s?\b.*\b(at|in)\b|\byou(?:'| a)re early\b|before the (sale|queue) (starts|opens)/i },
  { state: 'waiting-room', url: /\.queue-it\.net\b|\/queue\b|waiting-?room/i },
  { state: 'waiting-room', text: /\byou(?:'| a)re (now )?in (the )?(line|queue)\b|\bwaiting room\b|number in line|people ahead of you|your (estimated )?wait time|queue position/i },
  { state: 'cart', url: /\/cart\b/i },
  { state: 'sold-out', text: /\b(sold out|out of stock|no longer available|currently unavailable)\b/i },
  { state: 'not-yet', text: /\b(coming soon|notify me|launches? (on|at|in)|available (on|at) \w+|releases? (on|at))\b/i },
  { state: 'available', text: /\b(add to (cart|bag|basket)|buy (it )?now|purchase now|get tickets|select (tickets|seats))\b/i },
];

function find(re: RegExp, text: string): Evidence | null {
  const m = re.exec(text);
  if (!m) return null;
  const start = Math.max(0, m.index - 40);
  return { where: 'text', excerpt: text.slice(start, m.index + m[0].length + 40).replace(/\s+/g, ' ').trim() };
}

function number(text: string, re: RegExp): number | null {
  const m = re.exec(text);
  if (!m?.[1]) return null;
  const n = Number(m[1].replace(/[,\s.](?=\d{3}\b)/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * What a shopping page is showing right now, from its URL and visible text.
 * It reads; it never decides to click. `personsTurn` means "tell the person".
 */
export function classifyPage(page: PageObservation): PageClassification {
  const text = `${page.title ?? ''}\n${page.text}`.slice(0, 200_000);
  let state: PageState = 'unknown';
  const evidence: Evidence[] = [];
  for (const rule of RULES) {
    const urlHit = rule.url && rule.url.test(page.url) ? { where: 'url', excerpt: page.url.slice(0, 200) } : null;
    const textHit = rule.text ? find(rule.text, text) : null;
    if (urlHit || textHit) {
      state = rule.state;
      if (urlHit) evidence.push(urlHit);
      if (textHit) evidence.push(textHit);
      break;
    }
  }
  const place = number(text, /(?:number in line|queue (?:number|position)|position in (?:line|queue))[^\d]{0,20}(\d{1,3}(?:[, .]\d{3})+|\d{1,13})/i);
  const ahead = number(text, /(\d{1,3}(?:,\d{3})+|\d{1,10})\s+(?:people|users|visitors) ahead of you/i);
  const shown = place ?? ahead;
  const waitMinutes = number(text, /(?:estimated )?wait(?:ing)? time[^\d]{0,30}(\d{1,4})\s*(?:min|minutes)/i)
    ?? (/(?:wait(?:ing)? time)[^\n]{0,30}(?:less than a minute|under a minute)/i.test(text) ? 0 : null);

  const personsTurn = state === 'available' || state === 'cart' || state === 'checkout' || state === 'needs-person';
  const headline = {
    'pre-queue': 'You are in the waiting room before the sale starts.',
    'waiting-room': shown !== null ? `In line: ${place === null ? '' : 'position '}${shown.toLocaleString('en-US')}${place === null ? ' ahead' : ''}${waitMinutes !== null ? `, about ${waitMinutes} min` : ''}.` : 'In line. The page moves on its own.',
    available: 'Your turn: the product can be added to the cart now.',
    'sold-out': 'The page says it is sold out.',
    'not-yet': 'Not on sale yet.',
    cart: 'Your turn: the cart is open.',
    checkout: 'Your turn: checkout is open.',
    'needs-person': 'The site wants a person to complete a check.',
    unknown: 'Could not tell what this page is showing.',
  }[state];
  return { state, personsTurn, position: place, peopleAhead: ahead, waitMinutes, evidence, headline };
}
