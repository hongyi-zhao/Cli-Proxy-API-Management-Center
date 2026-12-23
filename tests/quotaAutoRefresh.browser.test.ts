import { expect, test } from 'bun:test';

const origin = process.env.SYSTEM_TEST_ORIGIN;
const playwright = process.env.SYSTEM_TEST_PLAYWRIGHT;

test.skipIf(!origin || !playwright)(
  'check now reschedules polling on either card and respects tab visibility',
  async () => {
    const { chromium } = await import(playwright!);
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
      const reads: string[] = [];
      let details = 0;
      let resetAt = 0;
      let grants = 0;
      let hints = 0;
      let recovered = false;
      let usageCheckedAt: string | undefined;
      const unexpected: string[] = [];
      const files = [
        { name: 'active.json', type: 'codex', auth_index: '1', codex_recovery_check: false },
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
          if (path.endsWith('/credentials/codex-recovery')) {
            if (
              request.method() !== 'GET' ||
              new URL(request.url()).searchParams.get('auth_index') !== '1'
            ) {
              unexpected.push(path);
            }
            hints++;
            return route.fulfill({
              json: { refresh: recovered, usage_checked_at: usageCheckedAt },
            });
          }
          if (path.endsWith('/requests/api-call')) {
            const { authIndex, method, url } = request.postDataJSON();
            if (method !== 'GET' || authIndex !== '1') unexpected.push(method + ':' + authIndex);
            if (url.endsWith('/wham/usage')) {
              reads.push(authIndex);
              if (resetAt) {
                const primary_window = {
                  used_percent: 100,
                  limit_window_seconds: 604800,
                  reset_at: resetAt,
                };
                const body = {
                  rate_limit: { allowed: false, limit_reached: true, primary_window },
                  credits: { balance: '0', unlimited: false },
                };
                return route.fulfill({ json: { status_code: 200, body } });
              }
              const primary_window = {
                used_percent: 11 + reads.length,
                limit_window_seconds: 18000,
              };
              return route.fulfill({
                json: { status_code: 200, body: { rate_limit: { primary_window } } },
              });
            }
            if (!url.endsWith('/rate-limit-reset-credits')) unexpected.push(url);
            details++;
            return route.fulfill({
              json: { status_code: 200, body: { available_count: grants, credits: [] } },
            });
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
      const check = page.getByRole('button', { name: 'Check now', exact: true });
      const retiredControls = page.getByRole('button', {
        name: /refresh quota|query quota|load quota|check quota/i,
      });
      await stamp.waitFor();
      expect(await retiredControls.count()).toBe(0);
      expect(await check.count()).toBe(1);
      expect(reads).toEqual(['1']);
      const first = await stamp.getAttribute('datetime');
      const countdown = page.getByText(/Next check in/).first();
      await countdown.waitFor();
      const original = await countdown.innerText();
      await page.clock.fastForward(4000);
      expect(await countdown.innerText()).not.toBe(original);
      expect(await stamp.getAttribute('datetime')).toBe(first);
      expect(reads).toHaveLength(1);
      await page.clock.fastForward(12_000);
      await page.waitForFunction(
        (old: string) =>
          document.querySelector('article time[datetime]')?.getAttribute('datetime') !== old,
        first
      );
      await stamp.waitFor();
      expect(reads).toEqual(['1', '1']);
      await page.getByText('87%', { exact: true }).first().waitFor();
      expect(details).toBe(1);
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
      expect(details).toBe(2);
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
      expect(await retiredControls.count()).toBe(0);
      expect(await check.count()).toBe(1);
      await page.reload();
      await page.locator('time[datetime]').first().waitFor();
      await page.waitForLoadState('networkidle');
      expect(reads).toHaveLength(5);
      expect(details).toBe(4);
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        window.dispatchEvent(new Event('offline'));
      });
      await page.clock.fastForward(65_000);
      expect(reads).toHaveLength(5);
      expect(await check.isDisabled()).toBe(true);
      await page.evaluate(() => {
        Reflect.deleteProperty(navigator, 'onLine');
        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('pageshow'));
      });
      // Wait for the sixth live value to render after both usage and grant details settle.
      await page.getByText('83%', { exact: true }).first().waitFor();
      expect(reads).toHaveLength(6);
      expect(details).toBe(5);
      expect(await retiredControls.count()).toBe(0);
      // Check the active credential ahead of its scheduled poll. The old
      // timer must not fire at +15s, and cached detail reads stay bounded.
      await page.clock.fastForward(6000);
      await check.click();
      await page.getByText('82%', { exact: true }).first().waitFor();
      expect(reads).toHaveLength(7);
      expect(details).toBe(5);
      await page.clock.fastForward(10_000);
      expect(reads).toHaveLength(7);
      await page.clock.fastForward(6000);
      await page.getByText('81%', { exact: true }).first().waitFor();
      expect(reads).toHaveLength(8);
      await page.goto(`${origin}/#/quota`);
      await page.getByText('80%', { exact: true }).first().waitFor();
      await check.focus();
      await check.press('Enter');
      await page.getByText('79%', { exact: true }).first().waitFor();
      expect(reads).toHaveLength(10);
      expect(details).toBe(6);
      // A blocked account stops the 15-second loop. An explicit check must still
      // see a new grant even if the usage summary has not reported it yet.
      resetAt = Math.floor((await page.evaluate(() => Date.now())) / 1000) + 3600;
      await check.click();
      const recovery = page.getByRole('button', { name: 'Check recovery now', exact: true });
      await recovery.waitFor();
      expect(await recovery.getAttribute('title')).toContain('does not spend credits');
      expect(await countdown.count()).toBe(0);
      await page.getByText('Quota exhausted', { exact: true }).waitFor();
      const fullCheck = page.getByText('Last full check', { exact: true });
      const schedule = page
        .getByText('Next full check', { exact: true })
        .locator('..')
        .locator('time');
      await fullCheck.waitFor();
      expect(await schedule.count()).toBe(2);
      await page.clock.fastForward(16_000);
      expect(reads).toHaveLength(11);
      const previousDetails = details;
      grants = 1;
      await recovery.click();
      await check.waitFor();
      expect(details).toBe(previousDetails + 1);
      expect(reads).toHaveLength(12);
      grants = 0;
      await page.goto(`${origin}/#/auth-files`);
      await recovery.waitFor();
      expect(reads).toHaveLength(13);
      await page.clock.fastForward(290_000);
      expect(reads).toHaveLength(13);
      // The next read brings the deadline forward. Check at reset, then
      // return to normal polling as soon as the upstream allows requests.
      resetAt = Math.floor((await page.evaluate(() => Date.now())) / 1000) + 40;
      await page.clock.fastForward(12_000);
      await page.waitForLoadState('networkidle');
      await recovery.waitFor();
      expect(reads).toHaveLength(14);
      resetAt = 0;
      await page.clock.fastForward(30_000);
      await check.waitFor();
      expect(reads).toHaveLength(15);
      await page.clock.fastForward(16_000);
      await page.getByText('73%', { exact: true }).first().waitFor();
      expect(reads).toHaveLength(16);
      expect(hints).toBe(0);
      // A capable gateway can signal early recovery without repeating full
      // reads or relying on the five-minute safety timer. Older gateways above
      // retain their original behavior.
      files[0].codex_recovery_check = true;
      resetAt = Math.floor((await page.evaluate(() => Date.now())) / 1000) + 3600;
      await page.reload();
      await page
        .getByText(/Watching for recovery/)
        .first()
        .waitFor();
      await recovery.waitFor();
      expect(reads).toHaveLength(17);
      await fullCheck.waitFor();
      const full = await schedule.first().getAttribute('datetime');
      const deadline = await schedule.last().getAttribute('datetime');
      expect(Date.parse(deadline) - Date.parse(full)).toBe(300_000);
      const observed = new Date(Date.parse(full) + 3000).toISOString();
      usageCheckedAt = observed.replace('Z', '456789Z');
      const hint = page.waitForResponse(/\/credentials\/codex-recovery/);
      await page.clock.fastForward(5500);
      await hint;
      await page.getByText('Last usage check', { exact: true }).waitFor({ timeout: 5000 });
      expect(await schedule.first().getAttribute('datetime')).toBe(observed);
      expect(await schedule.last().getAttribute('datetime')).toBe(deadline);
      expect(hints).toBe(1);
      // An older cached observation must not move either of the displayed times.
      usageCheckedAt = full;
      const cached = page.waitForResponse(/\/credentials\/codex-recovery/);
      await page.clock.fastForward(5500);
      await cached;
      await page.waitForLoadState('networkidle');
      expect(await schedule.first().getAttribute('datetime')).toBe(observed);
      expect(await schedule.last().getAttribute('datetime')).toBe(deadline);
      expect(hints).toBe(2);
      expect(reads).toHaveLength(17);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.clock.fastForward(65_000);
      expect(hints).toBe(2);
      recovered = true;
      resetAt = 0;
      await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.clock.fastForward(5500);
      await check.waitFor({ timeout: 5000 });
      expect(hints).toBe(3);
      expect(reads).toHaveLength(18);
      await page.clock.fastForward(6000);
      expect(hints).toBe(3);
      expect(unexpected).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000
);
