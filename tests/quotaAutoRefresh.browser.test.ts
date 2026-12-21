import { expect, test } from 'bun:test';

const origin = process.env.SYSTEM_TEST_ORIGIN;
const playwright = process.env.SYSTEM_TEST_PLAYWRIGHT;

test.skipIf(!origin || !playwright)(
  'quota polling follows card and tab visibility',
  async () => {
    const { chromium } = await import(playwright!);
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
      const reads: string[] = [];
      const unexpected: string[] = [];
      const files = [
        { name: 'active.json', type: 'codex', auth_index: '1' },
        { name: 'disabled.json', type: 'codex', auth_index: '2', disabled: true },
      ];
      await page.route(
        '**/v8/management/**',
        async (route: {
          request(): { url(): string; method(): string; postDataJSON(): Record<string, string> };
          fulfill(reply: object): Promise<void>;
        }) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (path.endsWith('/requests/api-call')) {
            const { authIndex, method, url } = request.postDataJSON();
            if (method !== 'GET' || authIndex !== '1') unexpected.push(method + ':' + authIndex);
            if (url.endsWith('/wham/usage')) {
              reads.push(authIndex);
              const primary_window = { used_percent: 12, limit_window_seconds: 18000 };
              return route.fulfill({
                json: { status_code: 200, body: { rate_limit: { primary_window } } },
              });
            }
            if (!url.endsWith('/rate-limit-reset-credits')) unexpected.push(url);
            return route.fulfill({ json: { status_code: 200, body: { credits: [] } } });
          }
          if (request.method() !== 'GET') unexpected.push(path);
          return route.fulfill({ json: path.endsWith('/credentials') ? { files } : {} });
        }
      );
      await page.clock.install();
      await page.goto(`${origin}/#/quota`);
      await page.locator('input[type=password]').fill('fixture-only');
      await page.getByRole('button', { name: 'Login', exact: true }).click();
      const stamp = page.locator('article time[datetime]').first();
      await stamp.waitFor();
      expect(reads).toEqual(['1']);
      const first = await stamp.getAttribute('datetime');
      await page.clock.fastForward(61_000);
      await page.waitForFunction(
        (old: string) =>
          document.querySelector('article time[datetime]')?.getAttribute('datetime') !== old,
        first
      );
      await stamp.waitFor();
      expect(reads).toEqual(['1', '1']);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.clock.fastForward(180_000);
      const resume = page.waitForResponse('**/requests/api-call');
      expect(reads).toHaveLength(2);
      await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await resume;
      await page.waitForLoadState('networkidle');
      expect(reads).toEqual(['1', '1', '1']);
      await page.goto(`${origin}/#/auth-files`);
      await page.locator('time[datetime]').first().waitFor();
      await page.waitForLoadState('networkidle');
      expect(reads).toHaveLength(3);
      expect(unexpected).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000
);
