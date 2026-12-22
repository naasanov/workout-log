import { expect, test, type Page } from '@playwright/test';

const PAGES = [
  { name: 'showcase', path: '/next/showcase', ready: 'showcase-header' },
  { name: 'charts mockup', path: '/next/mockups/charts', ready: 'charts-title' },
];

type Stub = { status: number; body: unknown };

async function stub(page: Page, get: Stub, post?: Stub) {
  const posts: { note: string; page: string; viewport: { width: number; height: number }; theme: string }[] = [];
  await page.route('**/api/ui-feedback', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      posts.push(req.postDataJSON());
      await route.fulfill({ status: post?.status ?? 201, contentType: 'application/json', body: JSON.stringify(post?.body ?? { ok: true, url: null }) });
    } else {
      await route.fulfill({ status: get.status, contentType: 'application/json', body: JSON.stringify(get.body) });
    }
  });
  return posts;
}

async function open(page: Page, path: string, ready: string) {
  await page.goto(path);
  await expect(page.getByTestId(ready)).toBeVisible();
  await page.getByTestId('ui-feedback-open').click();
  await expect(page.getByTestId('ui-feedback-drawer')).toBeVisible();
}

const ENABLED = { status: 200, body: { enabled: true, issue: 7 } };

for (const p of PAGES) {
  test.describe(p.name, () => {
    test('enabled flow sends the right body and toasts', async ({ page }) => {
      const posts = await stub(page, ENABLED);
      await open(page, p.path + '?a=1', p.ready);
      const send = page.getByTestId('ui-feedback-send');
      await expect(page.getByTestId('ui-feedback-input')).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(page.getByTestId('ui-feedback-page')).toContainText(`${p.path}?a=1`);
      await page.getByTestId('ui-feedback-input').fill('  The spacing is tight  ');
      await expect(send).toBeEnabled();
      await send.click();
      await expect(page.getByTestId('toast')).toHaveText(/Sent/);
      await expect(page.getByTestId('ui-feedback-drawer')).toHaveCount(0);
      expect(posts).toHaveLength(1);
      expect(posts[0].note).toBe('The spacing is tight');
      expect(posts[0].page).toBe(`${p.path}?a=1`);
      expect(posts[0].viewport).toEqual(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })));
      expect(posts[0].theme).toBe(await page.evaluate(() => document.documentElement.style.colorScheme));
      // The draft was cleared.
      await page.getByTestId('ui-feedback-open').click();
      await expect(page.getByTestId('ui-feedback-input')).toHaveValue('');
    });

    test('signed out shows the sign-in link', async ({ page }) => {
      await stub(page, { status: 401, body: { message: 'Unauthorized' } });
      await open(page, p.path, p.ready);
      await expect(page.getByTestId('ui-feedback-status')).toContainText('Sign in on this site first');
      await expect(page.getByTestId('ui-feedback-signin')).toBeVisible();
    });

    test('not enabled shows the explanation', async ({ page }) => {
      await stub(page, { status: 404, body: { message: 'Not found' } });
      await open(page, p.path, p.ready);
      await expect(page.getByTestId('ui-feedback-status')).toContainText("Feedback isn't turned on for this account here.");
    });

    test('a 502 keeps the text and shows the message', async ({ page }) => {
      await stub(page, ENABLED, { status: 502, body: { message: 'GitHub is unavailable' } });
      await open(page, p.path, p.ready);
      await page.getByTestId('ui-feedback-input').fill('Keep this');
      await page.getByTestId('ui-feedback-send').click();
      await expect(page.getByTestId('ui-feedback-error')).toHaveText('GitHub is unavailable');
      await expect(page.getByTestId('ui-feedback-input')).toHaveValue('Keep this');
    });
  });
}

test('the draft survives closing, Ctrl+Enter sends, and a network error offers Retry', async ({ page }) => {
  let fail = true;
  const posts: unknown[] = [];
  await page.route('**/api/ui-feedback', async (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ok: true, url: null }) });
    } else if (fail) await route.abort();
    else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ENABLED.body) });
  });
  await open(page, '/next/mockups/charts', 'charts-title');
  await expect(page.getByTestId('ui-feedback-retry')).toBeVisible();
  fail = false;
  await page.getByTestId('ui-feedback-retry').click();
  await page.getByTestId('ui-feedback-input').fill('Draft text');
  await page.getByTestId('ui-feedback-drawer-close').click();
  await expect(page.getByTestId('ui-feedback-drawer')).toHaveCount(0);
  await page.getByTestId('ui-feedback-open').click();
  await expect(page.getByTestId('ui-feedback-input')).toHaveValue('Draft text');
  await page.getByTestId('ui-feedback-input').press('Control+Enter');
  await expect(page.getByTestId('toast')).toHaveText(/Sent/);
  expect(posts).toHaveLength(1);
});

test('the button fits the header at 320px wide', async ({ page }) => {
  await stub(page, ENABLED);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/next/showcase');
  await expect(page.getByTestId('showcase-header')).toBeVisible();
  await expect(page.getByTestId('ui-feedback-open')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const box = await page.getByTestId('ui-feedback-open').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
});
