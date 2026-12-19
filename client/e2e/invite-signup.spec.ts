// Invite-only sign-up through the current SignUp page: a valid code creates the account (signed in
// only after the emailed link), a bad code shows the server's message under the field. ?invite= prefills the field.
import { test, expect, resetData } from './support/fixtures';
import { SEEDED_USER, SERVER_URL } from './support/env';

test.describe('invite-only sign-up', () => {
  test.afterAll(() => resetData());

  test('an unknown invite code is rejected under the field', async ({ page }) => {
    await page.goto('/sign-up');
    await page.locator('#email').fill('new-person@example.com');
    await page.locator('#password').fill('Str0ng!Passw0rd');
    await page.locator('#inviteCode').fill('ZZZZZZZZ');
    await page.getByRole('button', { name: 'Sign Up' }).click();
    await expect(page.getByText("That invite code isn't valid")).toBeVisible();
    await expect(page).toHaveURL(/sign-up/);
  });

  test('a valid code from the invite link creates the account but waits for email verification', async ({ page }) => {
    await page.goto(`/sign-up?invite=${SEEDED_USER.inviteCode}`);
    await expect(page.locator('#inviteCode')).toHaveValue(SEEDED_USER.inviteCode);
    await page.locator('#email').fill('invited-friend@example.com');
    await page.locator('#password').fill('Str0ng!Passw0rd');
    await page.getByRole('button', { name: 'Sign Up' }).click();
    // The check-your-email screen arrives with 2.4; until then the account exists but has no session.
    const login = () => page.context().request.post(`${SERVER_URL}/api/auth/login`, {
      data: { email: 'invited-friend@example.com', password: 'Str0ng!Passw0rd' },
    });
    await expect.poll(async () => (await login()).status()).toBe(403);
    expect((await (await login()).json()).code).toBe('email_unverified');
    expect((await page.context().request.get(`${SERVER_URL}/api/auth/me`)).status()).toBe(401);
  });
});
