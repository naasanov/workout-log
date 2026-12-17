// The public privacy policy at /privacy: loads signed out on a direct visit, and is
// reachable from the sign-in and sign-up pages.
import { test, expect } from '@playwright/test';

test.describe('privacy policy', () => {
  test('a direct visit shows the policy and sets the page title', async ({ page }) => {
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy Policy', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Who else sees your data' })).toBeVisible();
    await expect(page).toHaveTitle('Privacy Policy · Peak');
    await expect(page.getByText('Last updated: December 17, 2026')).toBeVisible();
  });

  for (const route of ['/sign-in', '/sign-up']) {
    test(`the Privacy link on ${route} opens the policy`, async ({ page }) => {
      await page.goto(route);
      await page.getByRole('link', { name: 'Privacy' }).click();
      await expect(page).toHaveURL(/\/privacy$/);
      await expect(page.getByRole('heading', { name: 'Privacy Policy', level: 1 })).toBeVisible();
    });
  }
});
