// Two devices (separate browser contexts, so separate cookie jars) stay signed in together;
// signing out one leaves the other signed in, and sign-out everywhere ends both.
import { test, expect, resetData, signInContext } from './support/fixtures';
import { SERVER_URL } from './support/env';

test.describe('multiple signed-in devices', () => {
  test.afterAll(() => resetData());

  test('signing out one device leaves the other signed in', async ({ browser, page, context }) => {
    test.setTimeout(120_000);
    await signInContext(context);
    const second = await browser.newContext({ viewport: page.viewportSize() ?? undefined, userAgent: await page.evaluate(() => navigator.userAgent) });
    try {
      await signInContext(second);
      const otherPage = await second.newPage();

      await page.goto('/');
      await otherPage.goto('/');
      await expect(page.getByText('Chest', { exact: true }).first()).toBeVisible();
      await expect(otherPage.getByText('Chest', { exact: true }).first()).toBeVisible();

      const out = await context.request.post(`${SERVER_URL}/api/auth/logout`);
      expect(out.ok()).toBe(true);

      await page.reload();
      await expect(page.getByRole('link', { name: 'Sign In' })).toBeVisible();
      await otherPage.reload();
      await expect(otherPage.getByText('Chest', { exact: true }).first()).toBeVisible();
      const status = await second.request.get(`${SERVER_URL}/api/auth/logged-in`);
      expect((await status.json()).data.signedIn).toBe(true);

      const everywhere = await second.request.post(`${SERVER_URL}/api/auth/logout-all`);
      expect(everywhere.status()).toBe(200);
      await otherPage.reload();
      await expect(otherPage.getByRole('link', { name: 'Sign In' })).toBeVisible();
    } finally {
      await second.close();
    }
  });
});
