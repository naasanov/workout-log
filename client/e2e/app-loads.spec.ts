// Pattern spec: sign in as the seeded user and check the app renders seeded data, on both
// viewports. Later tasks copy this shape and swap in their own acceptance criteria.
import { test, expect } from './support/fixtures';
import { SEEDED_USER } from './support/env';

test.describe('app with seeded data', () => {
  test('signed-in user sees their muscle groups', async ({ seededPage: page }) => {
    await page.goto('/');
    // Seeded sections; "Chest" is open by default and the others render as collapsed headers.
    await expect(page.getByText('Chest', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Hamstrings and Glutes').first()).toBeVisible();
    await expect(page).toHaveTitle(/Peak/);
  });

  test('signed-out visitor sees the sign-in link', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Sign In' })).toBeVisible();
  });

  test('signing in through the form lands on the seeded data', async ({ page }) => {
    await page.goto('/sign-in');
    await page.locator('input[type="email"], input[name="email"], input[type="text"]').first().fill(SEEDED_USER.email);
    await page.locator('input[type="password"]').fill(SEEDED_USER.password);
    await page.locator('form').getByRole('button').first().click();
    await expect(page.getByText('Chest', { exact: true }).first()).toBeVisible();
  });

  test('brand-new user sees no seeded exercises', async ({ emptyPage: page }) => {
    await page.goto('/');
    await expect(page.getByText('Chest', { exact: true })).toHaveCount(0);
  });
});
