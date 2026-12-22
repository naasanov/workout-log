import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const SHOTS = '/tmp/peak-showcase-shots/domain';
mkdirSync(SHOTS, { recursive: true });

const SECTIONS = ['set-cards', 'nutrient-rows', 'tray-bar', 'proposal-cards', 'home-widgets', 'pills', 'bottom-stacking'];
const BACKGROUND = { light: 'rgb(243, 247, 244)', dark: 'rgb(12, 19, 16)' };

async function open(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/next/showcase');
  await expect(page.getByTestId('showcase-header')).toBeVisible();
  await page.getByTestId(`theme-${scheme}`).click();
  await page.evaluate(() => document.fonts.ready);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`domain components (${scheme})`, () => {
    test.beforeEach(async ({ page }) => {
      await open(page, scheme);
    });

    test('every domain section renders, fits 320px, and has no placeholder', async ({ page }, info) => {
      for (const id of SECTIONS) {
        const section = page.getByTestId(`section-${id}`);
        await section.scrollIntoViewIfNeeded();
        await expect(page.getByTestId(`section-title-${id}`)).toBeVisible();
        expect((await section.boundingBox())!.height).toBeGreaterThan(100);
        await expect(section.getByText('Coming in a later task')).toHaveCount(0);
        await section.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-${id}.png` });
      }
      await page.setViewportSize({ width: 320, height: 700 });
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      for (const id of SECTIONS) {
        const section = page.getByTestId(`section-${id}`);
        const height = Math.ceil((await section.boundingBox())!.height);
        await page.setViewportSize({ width: 320, height: Math.min(height + 200, 7000) });
        await page.waitForTimeout(150);
        await section.scrollIntoViewIfNeeded();
        await page.getByTestId('showcase-header').evaluate((el) => (el.style.visibility = 'hidden'));
        await section.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-${id}-320.png` });
        await page.getByTestId('showcase-header').evaluate((el) => (el.style.visibility = 'visible'));
        // No control may sit past the right edge of a 320px screen.
        const clipped = await section.evaluate((el) => {
          const limit = window.innerWidth + 0.5;
          return [...el.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().right > limit && getComputedStyle(n).position !== 'fixed').length;
        });
        expect(clipped, `${id} overflows 320px`).toBe(0);
      }
    });

    test('the page background follows the theme', async ({ page }) => {
      const colors = await page.evaluate(() => ({ html: getComputedStyle(document.documentElement).backgroundColor, body: getComputedStyle(document.body).backgroundColor }));
      expect(colors.html).toBe(BACKGROUND[scheme]);
      expect(colors.body).toBe(BACKGROUND[scheme]);
    });

    test('the assistant panel narrows the page on desktop instead of covering it', async ({ page }, info) => {
      const desktop = (page.viewportSize()?.width ?? 0) >= 900;
      test.skip(!desktop, 'panel only exists from 900px');
      const scroll = page.getByTestId('showcase-scroll');
      const before = (await scroll.boundingBox())!;
      await page.getByTestId('open-assistant').scrollIntoViewIfNeeded();
      await page.getByTestId('open-assistant').click();
      await expect(page.getByTestId('assistant-sheet')).toBeVisible();
      await page.waitForTimeout(400);
      const sheet = (await page.getByTestId('assistant-sheet').boundingBox())!;
      const after = (await scroll.boundingBox())!;
      expect(after.width).toBeLessThanOrEqual(before.width - 439);
      expect(after.x + after.width).toBeLessThanOrEqual(sheet.x + 1);
      // The right-most content of a wide section stays visible left of the panel.
      await page.getByTestId('section-home-widgets').scrollIntoViewIfNeeded();
      const widget = (await page.getByTestId('widget-weight-target').boundingBox())!;
      expect(widget.x + widget.width).toBeLessThanOrEqual(sheet.x + 1);
      await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-assistant-open.png` });
      await page.getByTestId('assistant-close').click();
      await expect(page.getByTestId('assistant-sheet')).toBeHidden();
      await page.waitForTimeout(100);
      expect((await scroll.boundingBox())!.width).toBeGreaterThanOrEqual(before.width - 1);
    });

    test('set cards: PR badge, tap to edit, Done', async ({ page }) => {
      await page.getByTestId('section-set-cards').scrollIntoViewIfNeeded();
      await expect(page.getByTestId('set-card-pr-pr')).toBeVisible();
      await expect(page.getByTestId('set-card-weight_reps-0-text')).toHaveText('115 lb × 10');
      await expect(page.getByTestId('set-card-bodyweight_reps-2-text')).toContainText('Assisted 40 lb');
      await page.getByRole('button', { name: /Edit set 3/ }).click();
      await page.getByTestId('set-card-editable-reps').fill('12');
      await page.getByTestId('set-card-editable-done').click();
      await expect(page.getByTestId('set-card-editable-text')).toHaveText('115 lb × 12');
    });

    test('proposal cards: tree opens, rows edit and delete, confirm resolves', async ({ page }) => {
      await page.getByTestId('section-proposal-cards').scrollIntoViewIfNeeded();
      const card = page.getByTestId('proposal-batch');
      await expect(card.getByText('Confirm all')).toBeVisible();
      await card.getByTestId('proposal-batch-header').click();
      await expect(card.getByTestId('proposal-batch-tree')).toBeVisible();
      await card.getByTestId('proposal-batch-edit-back').click();
      await card.getByTestId('proposal-batch-input-back').fill('Back and rear delts');
      await card.getByTestId('proposal-batch-input-back').press('Enter');
      await expect(card.getByText('Back and rear delts')).toBeVisible();
      await card.getByTestId('proposal-batch-delete-back').click();
      await expect(card.getByText('Back and rear delts')).toHaveCount(0);
      await card.getByTestId('proposal-batch-confirm').click();
      await expect(page.getByTestId('proposal-batch-confirmed')).toBeVisible();
      for (const id of ['proposal-confirmed-card-confirmed', 'proposal-dismissed-card-dismissed', 'proposal-expired-card-expired', 'proposal-failed-error']) {
        await expect(page.getByTestId(id)).toBeVisible();
      }
    });

    test('tray bar: expand, remove an item, log', async ({ page }) => {
      await page.getByTestId('section-tray-bar').scrollIntoViewIfNeeded();
      const summary = page.getByTestId('tray-live-summary');
      await expect(summary).toContainText('4 items');
      await page.getByTestId('tray-live-toggle').click();
      await expect(page.getByTestId('tray-live-list')).toBeVisible();
      await page.getByRole('button', { name: 'Remove Brioche bun' }).click();
      await expect(summary).toContainText('3 items');
      await page.getByTestId('tray-live-log').click();
      await expect(summary).toContainText('empty');
      await expect(page.getByTestId('tray-live-log')).toBeDisabled();
    });

    test('nutrient rows and widgets show the documented states', async ({ page }) => {
      await page.getByTestId('section-nutrient-rows').scrollIntoViewIfNeeded();
      await expect(page.getByTestId('day-goals').getByTestId('calories-hero-value')).toHaveText('640 left');
      await expect(page.getByTestId('day-over').getByTestId('calories-hero-value')).toHaveText('120 over');
      await expect(page.getByTestId('day-no-goals').getByTestId('calories-hero-value')).toHaveText('1,240 eaten');
      await expect(page.getByTestId('day-no-goals').getByTestId('nutrients-card-protein-bar')).toHaveCount(0);
      await expect(page.getByTestId('day-goals').getByTestId('nutrients-card-sugar')).toHaveCount(0);
      await page.getByTestId('day-goals').getByTestId('nutrients-card-more').click();
      await expect(page.getByTestId('day-goals').getByTestId('nutrients-card-sugar')).toBeVisible();

      await page.getByTestId('section-home-widgets').scrollIntoViewIfNeeded();
      await expect(page.getByTestId('widget-weight-target-goal')).toHaveText('8 lb to go');
      await expect(page.getByTestId('widget-weight-reached-goal')).toHaveText('Goal reached');
      await expect(page.getByTestId('widget-weight-logged-logged')).toBeVisible();
      await expect(page.getByText('Log your first weigh-in')).toBeVisible();
      await expect(page.getByTestId('widget-nutrition-logging-logging')).toBeVisible();
      await expect(page.getByTestId('widget-nutrition-goals').getByTestId('widget-nutrition-goals-chip')).toHaveCount(3);
      await expect(page.getByTestId('widget-workout-after-prs')).toContainText('2 PRs: Bench 120 × 1, Incline 70 × 8');
      await expect(page.getByTestId('widget-weight-target-trend')).toBeVisible();
    });

    test('variant C button rises between the tabs without covering one', async ({ page }) => {
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        await page.getByTestId('stack-c').scrollIntoViewIfNeeded();
        const button = await page.getByTestId('stack-c-assistant').boundingBox();
        expect(button).not.toBeNull();
        for (const key of ['home', 'workouts', 'nutrition', 'weight']) {
          const tab = await page.getByTestId(`stack-c-tabs-${key}`).boundingBox();
          expect(tab).not.toBeNull();
          const overlaps = button!.x < tab!.x + tab!.width && button!.x + button!.width > tab!.x && button!.y < tab!.y + tab!.height && button!.y + button!.height > tab!.y;
          expect(overlaps, `${key} tab at ${width}px`).toBe(false);
        }
      }
    });

    test('variant B pills never truncate at 320', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.getByTestId('stack-b').scrollIntoViewIfNeeded();
      for (const id of ['pill-workout', 'pill-tray']) {
        const label = page.getByTestId('stack-b').getByTestId(id).locator('div[dir]').last();
        const clipped = await label.evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(clipped, id).toBe(false);
      }
    });

    test('the open-by-default proposal card shows its tree', async ({ page }) => {
      await page.getByTestId('proposal-editing').scrollIntoViewIfNeeded();
      await expect(page.getByTestId('proposal-editing-header')).toHaveAttribute('aria-label', /^Hide details/);
      await expect(page.getByTestId('proposal-editing').getByText('Bench press, Barbell')).toBeVisible();
    });

    test('showcase header links to the mockups', async ({ page }) => {
      await expect(page.getByTestId('link-mockup-charts')).toContainText('Chart mockups');
      await expect(page.getByTestId('link-mockup-quick-foods')).toContainText('Quick foods mockup');
    });
  });
}
