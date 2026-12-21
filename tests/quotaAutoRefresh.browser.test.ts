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
      const remember = page.locator('input[type=checkbox]').first();
      if (!(await remember.isChecked())) await remember.check({ force: true });
      await page.getByRole('button', { name: 'Login', exact: true }).click();
      const stamp = page.locator('article time[datetime]').first();
      const manualControls = page.getByRole('button', {
        name: /refresh quota|query quota|load quota|check quota/i,
      });
      await stamp.waitFor();
      expect(await manualControls.count()).toBe(0);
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
      const second = await stamp.getAttribute('datetime');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.clock.fastForward(180_000);
      expect(reads).toHaveLength(2);
      await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      });
      // Each usage read is followed by a separate credit-balance request. Wait for
      // the committed result, not just the first network response.
      await page.waitForFunction((old: string) => {
        const current = document.querySelector('article time[datetime]')?.getAttribute('datetime');
        return Boolean(current && current !== old);
      }, second);
      expect(reads).toEqual(['1', '1', '1']);
      const third = await stamp.getAttribute('datetime');
      await page.goto(`${origin}/#/auth-files`);
      await page.waitForFunction(
        (old: string) =>
          Array.from(document.querySelectorAll('time[datetime]')).some(
            (node) => node.getAttribute('datetime') !== old
          ),
        third
      );
      expect(reads).toHaveLength(4);
      expect(await manualControls.count()).toBe(0);
      await page.reload();
      await page.locator('time[datetime]').first().waitFor();
      await page.waitForLoadState('networkidle');
      expect(reads).toHaveLength(5);
      expect(await manualControls.count()).toBe(0);
      expect(unexpected).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000
);
