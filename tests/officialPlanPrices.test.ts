import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { apiCallApi } from '@/services/api/apiCall';
import {
  fetchOfficialPlanPrices,
  htmlToText,
  parseAntigravityPricing,
  parseClaudePricing,
  parseCodexPricing,
  type OfficialPlanPrices,
} from '@/utils/officialPlanPrices';
import { PAID_PLANS, applyPlanPriceEdits } from '@/utils/subscriptionPlanPrices';

/* Trimmed copies of the live pages of 2026-12-29, with the text that surrounds the prices. */

const token = (name: string, amount: string) =>
  `{"priceToken":"${name}","description":"/ miesiąc","id":"2Q9D","__typename":"prices","updatedAt":"2026-12-18T08:49:54.922Z","amount":"${amount}","compact":true}`;
const CODEX_TEXT = `
  <h2>Free</h2><p>AI do codziennych zadań</p><span>0&nbsp;zł</span><span>/ miesiąc</span>
  <h2>Go</h2><p>Szerszy dostęp</p><span>34,99&nbsp;zł</span><span>/ miesiąc</span>
  <h2>Plus</h2><p>Osiągaj więcej dzięki zaawansowanej AI</p><span>99,99&nbsp;zł</span><span>/ miesiąc</span>
  <h2>Pro</h2><p>Zwiększ swoją produktywność do maksimum</p><span>Od</span><span>439&nbsp;zł</span><span>/ miesiąc</span>
  <p>Do 2199&nbsp;zł miesięcznie w ramach środków</p>`;
const CODEX_TABLE = `<div role="cell"><!--[--><span>439\u00a0zł w planie Pro 100, 999,99\u00a0zł w planie Pro 200 lub 2199\u00a0zł w planie Pro 500.****</span><!--]--></div>`;
const CODEX_DATA = `<script>window.__data=[${[
  token('chatgpt.free', '0\u00a0zł'),
  token('chatgpt.go', '34,99\u00a0zł'),
  token('chatgpt.plus', '99,99\u00a0zł'),
  token('chatgpt.pro.5x', '439\u00a0zł'),
  token('chatgpt.team.yearly.2026', '71\u00a0zł'),
  token('chatgpt.team.premium.yearly.2026', '355\u00a0zł'),
].join(',')}]</script>`;
const CODEX = `<!doctype html><html><style>.a{width:1px}</style>${CODEX_TEXT}${CODEX_TABLE}${CODEX_DATA}</html>`;

const ANTIGRAVITY = `<title>Google AI Pro i Ultra – zyskaj dostęp do Gemini 4 Neon</title>
  <script>var decoy = "Google AI Pro zł 1,00 PLN / miesiąc";</script>
  <h3>Bezpłatnie</h3><p>zł 0 PLN / miesiąc z kontem Google</p>
  <h3>Google AI Plus</h3><p>Uzyskaj większy dostęp.</p><b>zł&nbsp;23,99 PLN</b> / miesiąc
  <h3>Google AI Pro</h3><p>Get expanded access.</p><b>zł&nbsp;97,99 PLN</b> / miesiąc
  <p>Zyskaj 4 razy wyższe limity wykorzystania</p>
  <h3>Google AI Ultra</h3><p>Cena od:</p><b>zł 469,99 PLN</b> / miesiąc
  <li>zł 469,99 PLN / miesiąc: 5 razy wyższe limity wykorzystania niż w AI Pro</li>
  <li>zł 979,99 PLN / miesiąc: 20 razy wyższe limity wykorzystania niż w AI Pro</li>
  <p>Plany: Google AI Plus, Google AI Pro, and Google AI Ultra.</p>`;

const CLAUDE = `<style>.price::before{content:"$1"}</style><h1>Pricing</h1>
  <h3>Free</h3><span>$0</span> Free for everyone
  <h3>Pro</h3><p>For everyday work</p><span>$<b>17</b></span>
  <p>Per month with annual subscription discount (<b>$200</b> billed up front). <b>$20</b> if billed monthly.</p>
  <h3>Max</h3><p>For all-day work</p><span>$100</span><p>Per month</p>
  <p>Everything in Pro, plus: 5x Pro usage. $100 a month in API credits</p>
  <h3>Ultra</h3><p>For your longest tasks</p><span>$200</span><p>Per month</p>
  <p>Everything in Max, plus: $200 a month in API credits, up from $100 on Max</p>
  <h3>Team</h3><p>For teams of 2 to 150</p><h4>Standard seat</h4><p>All Claude features, plus more usage than Pro*</p>
  <p>$20 Per seat / month if billed annually. $25 if billed monthly.</p>
  <h4>Premium seat</h4><p>$100 Per seat / month if billed annually. $125 if billed monthly.</p>`;

const values = (plans: OfficialPlanPrices | undefined) =>
  Object.fromEntries(Object.entries(plans ?? {}).map(([key, entry]) => [key, entry?.price]));
const CODEX_PRICES = {
  plus: 99.99,
  prolite: 439,
  pro: 999.99,
  promax: 2199,
  team: 71,
  business_premium: 355,
};
const ANTIGRAVITY_PRICES = { pro: 97.99, 'ultra-lite': 469.99, ultra: 979.99 };
const CLAUDE_PRICES = { plan_pro: 20, plan_max5: 100, plan_max20: 200, plan_team: 25 };

afterEach(() => mock.restore());

test('visible text has no markup, scripts or non-breaking spaces', () => {
  expect(
    htmlToText('<style>a{}</style>99,99&nbsp;z&#322;<!-- x --><script>1</script>\u00a0/ <b>m</b>')
  ).toBe(' 99,99 zł / m ');
  expect(htmlToText('a &#99999999; &unknown; b')).toBe('a &#99999999; &unknown; b');
  expect(htmlToText('a<script>never closed')).toBe('a ');
});

describe('Codex', () => {
  test('reads every plan in PLN per month, also the ones billed yearly', () => {
    const plans = parseCodexPricing(CODEX);
    expect(values(plans)).toEqual(CODEX_PRICES);
    expect(plans.team).toEqual({ price: 71, currency: 'PLN', billingPeriod: 'monthly' });
  });

  test('falls back to the text for Plus and to the data for Pro 100', () => {
    expect(values(parseCodexPricing(CODEX_TEXT))).toEqual({ plus: 99.99 });
    expect(values(parseCodexPricing(CODEX_DATA))).toEqual({
      plus: 99.99,
      prolite: 439,
      team: 71,
      business_premium: 355,
    });
  });

  test('reads data escaped inside another string, and thousands with a space', () => {
    const inner = JSON.stringify(token('chatgpt.plus', '1\u00a0299,50\u00a0zł'));
    const escaped = `<script>push(${inner.replace(/\u00a0/g, '\\u00a0')})</script>`;
    expect(escaped).toContain('\\"amount\\":\\"1\\u00a0299,50\\u00a0zł\\"');
    expect(values(parseCodexPricing(escaped))).toEqual({ plus: 1299.5 });
  });

  test('ignores another currency, a neighbouring token and absurd amounts', () => {
    for (const amount of ['$20', '0\u00a0zł', '100001\u00a0zł']) {
      const data = token('chatgpt.plus', amount) + token('chatgpt.go', '34,99\u00a0zł');
      expect(parseCodexPricing(`<script>${data}</script>`)).toEqual({});
    }
  });
});

describe('Antigravity', () => {
  test('reads Pro past the page title, and both sizes of Ultra', () => {
    expect(values(parseAntigravityPricing(ANTIGRAVITY))).toEqual(ANTIGRAVITY_PRICES);
  });

  test('never takes the price of another plan for Pro', () => {
    const withoutPro = ANTIGRAVITY.replace(/<b>zł&nbsp;97,99 PLN<\/b>/, '');
    expect(values(parseAntigravityPricing(withoutPro))).toEqual({
      'ultra-lite': 469.99,
      ultra: 979.99,
    });
  });
});

describe('Claude', () => {
  test('reads the monthly prices in USD, not the annual discount or API credits', () => {
    const plans = parseClaudePricing(CLAUDE);
    expect(values(plans)).toEqual(CLAUDE_PRICES);
    expect(plans.plan_pro).toEqual({ price: 20, currency: 'USD', billingPeriod: 'monthly' });
  });

  test('accepts "Max 20x" in place of Ultra', () => {
    const older = 'Max 5x From $100 per month. Max 20x From $200 per month.';
    expect(values(parseClaudePricing(older))).toEqual({ plan_max5: 100, plan_max20: 200 });
    expect(values(parseClaudePricing('Max 20x From $200 per month.'))).toEqual({ plan_max20: 200 });
  });

  test('a plan without its own price stays unknown', () => {
    const missing = CLAUDE.replace('<b>$20</b> if billed monthly.', '').replace(
      '<span>$100</span>',
      ''
    );
    expect(values(parseClaudePricing(missing))).toEqual({ plan_max20: 200, plan_team: 25 });
  });
});

describe('fetchOfficialPlanPrices', () => {
  const PAGES = { 'chatgpt.com': CODEX, 'gemini.google': ANTIGRAVITY, 'claude.com': CLAUDE };
  const serve = (broken: Record<string, { status?: number; body?: string; error?: Error }> = {}) =>
    spyOn(apiCallApi, 'request').mockImplementation(async ({ url }) => {
      const { hostname } = new URL(url);
      const { status = 200, body, error } = broken[hostname] ?? {};
      if (error) throw error;
      const bodyText = body ?? PAGES[hostname as keyof typeof PAGES];
      return { statusCode: status, header: {}, bodyText, body: bodyText };
    });

  test('reads all three pages without a credential', async () => {
    const request = serve();
    const result = await fetchOfficialPlanPrices();
    expect(result).toMatchObject({ count: 13, failedProviders: [], errors: {} });
    expect(values(result.plans.codex)).toEqual(CODEX_PRICES);
    expect(values(result.plans.antigravity)).toEqual(ANTIGRAVITY_PRICES);
    expect(values(result.plans.claude)).toEqual(CLAUDE_PRICES);
    for (const [provider, plans] of Object.entries(PAID_PLANS)) {
      const found = Object.keys(result.plans[provider as keyof typeof PAID_PLANS]!);
      expect(found.sort()).toEqual(plans.map(({ planKey }) => planKey).sort());
    }
    expect(request).toHaveBeenCalledTimes(3);
    for (const [payload] of request.mock.calls) {
      expect(payload.authIndex).toBeUndefined();
      expect(payload.header?.['User-Agent']).toContain('Chrome/');
    }
  });

  test.each([
    ['an error status, even with a readable page', { status: 403 }, 'HTTP 403'],
    ['a redesigned page', { body: '<p>Hello</p>' }, 'No prices found on the page'],
    ['a network error', { error: new Error('offline') }, 'offline'],
  ])('%s fails only its provider', async (_, broken, message) => {
    serve({ 'claude.com': broken });
    const result = await fetchOfficialPlanPrices();
    expect(result).toMatchObject({
      count: 9,
      failedProviders: ['claude'],
      errors: { claude: message },
    });
    expect(result.plans).not.toHaveProperty('claude');
    expect(values(result.plans.codex)).toEqual(CODEX_PRICES);
  });

  test('a preview of the result leaves the rows of a failed provider alone', async () => {
    serve({ 'claude.com': { status: 500 } });
    const { plans } = await fetchOfficialPlanPrices();
    const typed = { price: 99, currency: 'EUR', billingPeriod: 'monthly' as const };
    const edits = Object.fromEntries(
      Object.entries(plans.codex!).map(([key, entry]) => [
        `codex:${key}`,
        { ...entry!, price: String(entry!.price) },
      ])
    );
    expect(
      applyPlanPriceEdits({ claude: { updatedAt: 1, plans: { plan_pro: typed } } }, edits)
    ).toMatchObject({
      ok: true,
      catalog: {
        claude: { plans: { plan_pro: typed } },
        codex: { plans: { plus: { price: 99.99 } } },
      },
    });
  });
});
