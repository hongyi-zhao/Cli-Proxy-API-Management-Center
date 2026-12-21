import { expect, test } from 'bun:test';

const origin = process.env.SYSTEM_TEST_ORIGIN;
const playwright = process.env.SYSTEM_TEST_PLAYWRIGHT;

test.skipIf(!origin || !playwright)(
  'upstream overload shows only a timer, expires automatically and preserves quota and sign-in',
  async () => {
    const { chromium } = await import(playwright!);
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
      const unexpected: string[] = [];
      let listReads = 0;
      let cooling = true;
      const status_message = JSON.stringify({
        error: {
          type: 'service_unavailable_error',
          message: 'Our servers are currently overloaded. Please try again later.',
          headers: { 'retry-after': '30' },
        },
        sequence_number: 3,
      });
      const cooldown = {
        scope: 'model',
        model_key: 'model-a',
        reason: 'transient_error',
        retry_at: '2026-07-17T10:00:30Z',
        remaining_seconds: 30,
        http_status: 502,
      };
      await page.route(
        '**/v8/management/**',
        async (route: {
          request(): { url(): string; method(): string; postDataJSON(): Record<string, string> };
          fulfill(reply: object): Promise<void>;
        }) => {
          const req = route.request();
          const path = new URL(req.url()).pathname;
          if (path.endsWith('/requests/api-call')) {
            const { method, authIndex, url } = req.postDataJSON();
            if (method !== 'GET' || authIndex !== '1') unexpected.push(method + ':' + authIndex);
            const primary_window = { used_percent: 23, limit_window_seconds: 604800 };
            const body = url.endsWith('/wham/usage')
              ? { rate_limit: { primary_window } }
              : { credits: [] };
            return route.fulfill({ json: { status_code: 200, body } });
          }
          if (req.method() !== 'GET') unexpected.push(path);
          if (!path.endsWith('/credentials')) return route.fulfill({ json: {} });
          listReads++;
          const files = [
            {
              name: 'busy.json',
              type: 'codex',
              auth_index: '1',
              status: 'error',
              unavailable: true,
              status_message,
              cooldowns: cooling ? [cooldown] : [],
              failed: 1,
            },
            {
              name: 'revoked.json',
              type: 'codex',
              auth_index: '2',
              requires_sign_in: true,
              status_message: JSON.stringify({
                error: { message: 'Token revoked', headers: { trace: 'private-id' } },
              }),
            },
          ];
          return route.fulfill({ json: { files } });
        }
      );
      await page.clock.install();
      await page.goto(origin + '/#/auth-files');
      await page.locator('input[type=password]').fill('fixture-only');
      const remember = page.locator('input[type=checkbox]').first();
      if (!(await remember.isChecked())) await remember.check({ force: true });
      await page.getByRole('button', { name: 'Login', exact: true }).click();
      const timer = page.getByText('1 model cooling down', { exact: true });
      const signIn = page.getByRole('button', { name: 'Sign in again', exact: true });
      const checkCards = async () => {
        await page.getByText('77%', { exact: true }).first().waitFor();
        await signIn.waitFor();
        const markup = await page
          .locator('article')
          .evaluateAll((cards: Element[]) => cards.map((card) => card.outerHTML).join(''));
        expect(markup).not.toMatch(
          /overloaded|retry-after|sequence_number|private-id|service_unavailable_error/
        );
        expect(markup).toContain('Token revoked');
      };
      await timer.waitFor();
      await checkCards();
      await page.reload();
      await timer.waitFor();
      await checkCards();
      const before = listReads;
      cooling = false;
      const refreshed = page.waitForResponse('**/v8/management/credentials');
      await page.clock.fastForward(32_000);
      await refreshed;
      await timer.waitFor({ state: 'detached' });
      await checkCards();
      await page.clock.fastForward(5_000);
      expect(listReads).toBe(before + 1);
      expect(unexpected).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000
);
