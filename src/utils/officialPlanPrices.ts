/**
 * Current list prices of the paid plans, read from each provider's public pricing page.
 *
 * The pages have no price API, so this reads their text and embedded data. Every pattern names its
 * plan and its unit: a redesigned page yields no price rather than the wrong one. ChatGPT and
 * Google are read in Polish (PLN, tax included), Claude in USD before tax.
 */

import { apiCallApi } from '@/services/api/apiCall';
import { getErrorMessage } from '@/utils/helpers';
import {
  PLAN_PRICE_PROVIDERS,
  type PlanPriceEntry,
  type PlanPriceProvider,
} from '@/utils/subscriptionPlanPrices';

export type OfficialPlanPrices = Partial<Record<string, PlanPriceEntry>>;

export interface OfficialPlanPricesResult {
  plans: Partial<Record<PlanPriceProvider, OfficialPlanPrices>>;
  /** Plans with a price, over all providers. */
  count: number;
  failedProviders: PlanPriceProvider[];
  errors: Partial<Record<PlanPriceProvider, string>>;
}

const REQUEST_HEADER = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.8',
};
const MAX_PRICE = 100_000;

/* --------------------------------------------------------------------- text */

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  dollar: '$',
};

const decodeEntities = (text: string): string =>
  text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (entity, hex, decimal, name) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });

/** The visible text of a page on one line; non-breaking spaces become plain ones. */
export const htmlToText = (html: string): string =>
  decodeEntities(
    html
      .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
      .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
      .replace(/<[^>]*>/g, ' ')
  ).replace(/\s+/g, ' ');

/** `99,99`, `2199`, `2 199,50` */
const PLN = String.raw`(\d{1,3}(?:\s\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)`;
/** `20`, `1,200`, `19.99` */
const USD = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;

const parsePln = (text: string): number => Number(text.replace(/\s/g, '').replace(',', '.'));
const parseUsd = (text: string): number => Number(text.replace(/,/g, ''));

type Reading = number | null;

/** The first plausible price, trying the patterns in order and every match of each. */
const readPrice = (
  parse: (text: string) => number,
  ...attempts: Array<[source: string, pattern: string]>
): Reading => {
  for (const [source, pattern] of attempts) {
    for (const match of source.matchAll(new RegExp(pattern, 'g'))) {
      const price = parse(match[1]);
      if (price > 0 && price <= MAX_PRICE) return price;
    }
  }
  return null;
};

const monthly = (currency: string, readings: Record<string, Reading>): OfficialPlanPrices =>
  Object.fromEntries(
    Object.entries(readings).flatMap(([planKey, price]) =>
      price === null ? [] : [[planKey, { price, currency, billingPeriod: 'monthly' as const }]]
    )
  );

/* -------------------------------------------------------------------- pages */

export function parseCodexPricing(html: string): OfficialPlanPrices {
  const text = htmlToText(html);
  // Prices also sit in embedded JSON, which may itself be a string inside JSON.
  const data = html.replace(/\\+"/g, '"').replace(/\\+u(?:00a0|202f)/gi, ' ');
  const token = (name: string): [string, string] => [
    data,
    String.raw`"priceToken":\s*"${name.replace(/\./g, '\\.')}"[^{}]*?"amount":\s*"${PLN}\s*(?:zł|PLN)"`,
  ];
  // The comparison table is the only place that tells the three Pro sizes apart. Its row lists the
  // monthly API credit of each size: equal to the price for Pro 100, taken to be so for the others.
  const inPlan = (name: string): [string, string] => [
    text,
    String.raw`${PLN}\s*zł w planie ${name}(?!\d)`,
  ];
  return monthly('PLN', {
    plus: readPrice(parsePln, token('chatgpt.plus'), [
      text,
      String.raw`\bPlus\b(?:(?!zł|\bGo\b|\bPro\b).){0,200}?${PLN}\s*zł\s*/\s*miesiąc`,
    ]),
    prolite: readPrice(parsePln, inPlan('Pro 100'), token('chatgpt.pro.5x')),
    pro: readPrice(parsePln, inPlan('Pro 200')),
    promax: readPrice(parsePln, inPlan('Pro 500')),
    // Billed yearly, but shown per month. As 'yearly' the summary would divide it by twelve again.
    team: readPrice(parsePln, token('chatgpt.team.yearly.2026')),
    business_premium: readPrice(parsePln, token('chatgpt.team.premium.yearly.2026')),
  });
}

export function parseAntigravityPricing(html: string): OfficialPlanPrices {
  const text = htmlToText(html);
  const perMonth = String.raw`${PLN}\s*PLN\s*/\s*miesiąc`;
  // Ultra comes in two sizes, told apart by their limit compared with Pro.
  const ultra = (times: number) => String.raw`${perMonth}\s*:\s*${times} razy wyższe`;
  return monthly('PLN', {
    pro: readPrice(parsePln, [
      text,
      // The name also opens the page title, far from any price.
      String.raw`Google AI Pro\b(?:(?!Google AI (?:Plus|Ultra)|PLN).){0,300}?${perMonth}`,
    ]),
    'ultra-lite': readPrice(parsePln, [text, ultra(5)]),
    ultra: readPrice(parsePln, [text, ultra(20)]),
  });
}

export function parseClaudePricing(html: string): OfficialPlanPrices {
  const text = htmlToText(html);
  // Neither another amount nor the next plan may stand between a plan's name and its price.
  const perMonth = String.raw`(?:(?!\bUltra\b)[^$]){0,200}?\$\s*${USD}\s*[Pp]er month`;
  return monthly('USD', {
    plan_pro: readPrice(parseUsd, [
      text,
      // "seat" would mean the Team prices, which are described as "more usage than Pro".
      String.raw`\bPro\b(?:(?!\bMax\b|\bTeam\b|\bseat\b).){0,300}?\$\s*${USD} if billed monthly`,
    ]),
    plan_max5: readPrice(parseUsd, [text, String.raw`\bMax\b(?! 20x)${perMonth}`]),
    plan_max20: readPrice(
      parseUsd,
      [text, String.raw`\bUltra\b${perMonth}`],
      [text, String.raw`\bMax 20x\b${perMonth}`]
    ),
    plan_team: readPrice(parseUsd, [
      text,
      String.raw`\bTeam\b[^$]{0,300}?Standard seat(?:(?!Premium seat).){0,300}?\$\s*${USD} if billed monthly`,
    ]),
  });
}

/* ------------------------------------------------------------------ request */

const PAGES: Record<
  PlanPriceProvider,
  { url: string; parse: (html: string) => OfficialPlanPrices }
> = {
  codex: { url: 'https://chatgpt.com/pl-PL/pricing/', parse: parseCodexPricing },
  claude: { url: 'https://claude.com/pricing', parse: parseClaudePricing },
  antigravity: {
    url: 'https://gemini.google/pl/subscriptions/?hl=pl',
    parse: parseAntigravityPricing,
  },
};

const fetchProvider = async (provider: PlanPriceProvider): Promise<OfficialPlanPrices> => {
  const { url, parse } = PAGES[provider];
  const result = await apiCallApi.request({ method: 'GET', url, header: REQUEST_HEADER });
  if (result.statusCode < 200 || result.statusCode > 299) {
    throw new Error(`HTTP ${result.statusCode}`);
  }
  const plans = parse(result.bodyText);
  if (Object.keys(plans).length === 0) throw new Error('No prices found on the page');
  return plans;
};

/** Read all pages at once. Never rejects: a provider that fails is named in the result. */
export async function fetchOfficialPlanPrices(): Promise<OfficialPlanPricesResult> {
  const settled = await Promise.allSettled(PLAN_PRICE_PROVIDERS.map(fetchProvider));
  const result: OfficialPlanPricesResult = { plans: {}, count: 0, failedProviders: [], errors: {} };
  settled.forEach((outcome, index) => {
    const provider = PLAN_PRICE_PROVIDERS[index];
    if (outcome.status === 'fulfilled') {
      result.plans[provider] = outcome.value;
      result.count += Object.keys(outcome.value).length;
    } else {
      result.failedProviders.push(provider);
      result.errors[provider] = getErrorMessage(outcome.reason, 'Request failed');
    }
  });
  return result;
}
