// Sign in with Google through the fake Google service (server side only; the buttons come with 2.4).
// Navigating to /api/auth/google/start follows the fake's redirect back into the app and lands signed in.
import { test, expect, resetData, scriptGoogle } from './support/fixtures';
import { SEEDED_USER, SERVER_URL } from './support/env';

test.describe('sign in with Google', () => {
  test.beforeEach(() => resetData());
  test.afterAll(() => {
    scriptGoogle({});
    resetData();
  });

  test('a new Google user with an invite code is created and signed in', async ({ page }) => {
    scriptGoogle({ sub: 'e2e-new-sub', email: 'e2e-google-new@example.com', name: 'New Google' });
    await page.goto(`${SERVER_URL}/api/auth/google/start?intent=signup&invite=${SEEDED_USER.inviteCode}`);
    await expect(page).not.toHaveURL(/sign-in|sign-up/);
    const me = await page.context().request.get(`${SERVER_URL}/api/auth/me`);
    expect(me.status()).toBe(200);
    const { user } = (await me.json()).data;
    expect(user.email).toBe('e2e-google-new@example.com');
    expect(user.hasGoogle).toBe(true);
    expect(user.hasPassword).toBe(false);
  });

  test('a new Google user without an invite code is parked for sign-up', async ({ page }) => {
    scriptGoogle({ sub: 'e2e-pending-sub', email: 'e2e-google-pending@example.com' });
    await page.goto(`${SERVER_URL}/api/auth/google/start?intent=signin`);
    await expect(page).toHaveURL(/sign-up\?google=pending/);
    const done = await page.context().request.post(`${SERVER_URL}/api/auth/google/complete`, {
      data: { inviteCode: SEEDED_USER.inviteCode },
    });
    expect(done.status()).toBe(201);
    const me = await page.context().request.get(`${SERVER_URL}/api/auth/me`);
    expect(me.status()).toBe(200);
  });

  test('an existing user signs in with Google by email match', async ({ page }) => {
    scriptGoogle({ sub: 'e2e-seeded-sub', email: SEEDED_USER.email });
    await page.goto(`${SERVER_URL}/api/auth/google/start?intent=signin`);
    await expect(page).not.toHaveURL(/sign-in|sign-up/);
    const me = await page.context().request.get(`${SERVER_URL}/api/auth/me`);
    expect(me.status()).toBe(200);
    const { user } = (await me.json()).data;
    expect(user.email).toBe(SEEDED_USER.email);
    expect(user.hasGoogle).toBe(true);
    expect(user.hasPassword).toBe(true);
  });

  test('an unverified Google email is refused', async ({ page }) => {
    scriptGoogle({ sub: 'e2e-unverified', email: 'someone@example.com', emailVerified: false });
    await page.goto(`${SERVER_URL}/api/auth/google/start?intent=signin`);
    await expect(page).toHaveURL(/sign-in\?google_error=unverified/);
  });
});
