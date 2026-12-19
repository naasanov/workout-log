import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SHOTS = '/tmp/peak-showcase-shots';
mkdirSync(SHOTS, { recursive: true });

const registry = readFileSync(join(process.cwd(), 'src/showcase/sections/index.ts'), 'utf8');
const SECTION_IDS = [...registry.matchAll(/\{ id: '([^']+)'/g)].map((m) => m[1]);

async function open(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/next/showcase');
  await expect(page.getByTestId('showcase-header')).toBeVisible();
  await page.getByTestId(`theme-${scheme}`).click();
  await page.evaluate(() => document.fonts.ready);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`showcase (${scheme})`, () => {
    test.beforeEach(async ({ page }) => {
      await open(page, scheme);
    });

    const shot = (page: Page, project: string, name: string) => page.screenshot({ path: `${SHOTS}/${project}-${scheme}-${name}.png` });

    test('registry has the expected sections and every one renders', async ({ page }, info) => {
      expect(SECTION_IDS.length).toBeGreaterThanOrEqual(19);
      await shot(page, info.project.name, 'top');
      for (const id of SECTION_IDS) {
        const section = page.getByTestId(`section-${id}`);
        await section.scrollIntoViewIfNeeded();
        await expect(page.getByTestId(`section-title-${id}`)).toBeVisible();
        const box = await section.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThan(40);
        if (['buttons', 'bottom-stacking', 'navigation', 'foundations', 'skeletons', 'empty-error', 'cards-rows', 'chart-styles'].includes(id)) {
          await section.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-section-${id}.png` });
        }
      }
      await expect(page.getByText('Coming in a later task').first()).toBeAttached();
      await expect(page.getByTestId('shared-pure-demo')).toHaveText('185 lb is 83.9 kg');
    });

    test('no horizontal overflow at 320px wide', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test('index chip scrolls to its section', async ({ page }) => {
      await page.getByTestId('index-bottom-stacking').click();
      await expect(page.getByTestId('stack-a')).toBeInViewport({ timeout: 5000 });
    });

    test('drawer closes with the close button and with a tap on the dim', async ({ page }, info) => {
      const open = page.getByTestId('open-drawer');
      await open.scrollIntoViewIfNeeded();
      await open.click();
      await expect(page.getByTestId('drawer')).toBeVisible();
      await shot(page, info.project.name, 'drawer');
      await page.getByTestId('drawer-close').click();
      await expect(page.getByTestId('drawer')).toBeHidden();
      await open.click();
      await expect(page.getByTestId('drawer')).toBeVisible();
      await page.getByTestId('drawer-dim').click({ position: { x: 8, y: 8 } });
      await expect(page.getByTestId('drawer')).toBeHidden();
    });

    test('dialogs confirm, cancel and say what will be lost', async ({ page }, info) => {
      const open = page.getByTestId('open-dialog-destructive');
      await open.scrollIntoViewIfNeeded();
      await open.click();
      await expect(page.getByTestId('dialog-destructive-loses')).toContainText('You will lose');
      await shot(page, info.project.name, 'dialog-destructive');
      await page.getByTestId('dialog-destructive-cancel').click();
      await expect(page.getByTestId('dialog-destructive')).toBeHidden();
      await open.click();
      await page.getByTestId('dialog-destructive-dim').click({ position: { x: 8, y: 8 } });
      await expect(page.getByTestId('dialog-destructive')).toBeHidden();
      await open.click();
      await page.getByTestId('dialog-destructive-confirm').click();
      await expect(page.getByTestId('dialog-destructive')).toBeHidden();
      await page.getByTestId('open-dialog').click();
      await expect(page.getByTestId('dialog')).toBeVisible();
      await expect(page.getByTestId('dialog-loses')).toHaveCount(0);
      await page.getByTestId('dialog-confirm').click();
      await expect(page.getByTestId('dialog')).toBeHidden();
    });

    test('assistant sheet focuses the composer, ignores dragging, and closes by button, dim and Escape', async ({ page }, info) => {
      const desktop = (page.viewportSize()?.width ?? 0) >= 900;
      await page.getByTestId('open-assistant').scrollIntoViewIfNeeded();
      await page.getByTestId('open-assistant').click();
      await expect(page.getByTestId('assistant-sheet')).toBeVisible();
      await expect(page.getByTestId('assistant-composer')).toBeFocused();
      await expect(page.getByTestId('assistant-message-4')).toBeVisible();
      await page.waitForTimeout(400); // slide-in finished
      await shot(page, info.project.name, 'assistant');

      const sheet = await page.getByTestId('assistant-sheet').boundingBox();
      if (desktop) expect(sheet!.width).toBeLessThan(500);
      else expect(sheet!.height).toBeGreaterThan(844 * 0.85);

      // A drag down (mobile) or right (desktop) from the header must not close it.
      const x = sheet!.x + sheet!.width / 2;
      const y = sheet!.y + 28;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(desktop ? x + 300 : x, desktop ? y : y + 400, { steps: 12 });
      await page.mouse.up();
      await expect(page.getByTestId('assistant-sheet')).toBeVisible();
      const after = await page.getByTestId('assistant-sheet').boundingBox();
      expect(Math.abs(after!.y - sheet!.y)).toBeLessThan(2);
      expect(Math.abs(after!.x - sheet!.x)).toBeLessThan(2);

      await page.getByTestId('assistant-close').click();
      await expect(page.getByTestId('assistant-sheet')).toBeHidden();

      await page.getByTestId('open-assistant').click();
      await expect(page.getByTestId('assistant-sheet')).toBeVisible();
      if (!desktop) {
        await page.getByTestId('assistant-dim').click({ position: { x: 20, y: 20 } });
        await expect(page.getByTestId('assistant-sheet')).toBeHidden();
        await page.getByTestId('open-assistant').click();
      }
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('assistant-sheet')).toBeHidden();
    });

    test('toast Undo fires and dismisses the toast', async ({ page }, info) => {
      await page.getByTestId('show-toast').scrollIntoViewIfNeeded();
      await page.getByTestId('show-toast').click();
      await expect(page.getByTestId('toast')).toContainText('Deleted');
      await shot(page, info.project.name, 'toast');
      await page.getByTestId('toast-action').click();
      await expect(page.getByTestId('undo-count')).toHaveText('Undone: 1');
      await expect(page.getByTestId('toast')).toBeHidden();
    });

    test('inputs use 16px text and tap targets are at least 44px', async ({ page }) => {
      const field = page.getByTestId('field-default');
      await field.scrollIntoViewIfNeeded();
      expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      await expect(page.getByTestId('field-error-error')).toContainText('Weight must be');
      for (const id of ['theme-light', 'index-foundations', 'topbar-profile', 'tab-home']) {
        const box = await page.getByTestId(id).first().boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(43.5);
        expect(box!.width).toBeGreaterThanOrEqual(43.5);
      }
    });
  });
}
