// Pattern spec: drive the assistant with scripted fake model output. Each scripted step
// answers one model call, so the real agent loop, tools and streaming run for real.
import { test, expect } from './support/fixtures';

test('assistant streams a scripted reply', async ({ seededPage: page, scriptAssistant }) => {
  scriptAssistant([{ text: 'Your bench press is up 15 lb. Keep going!' }]);
  await page.goto('/');

  await page.getByRole('button', { name: 'Open Peak chat' }).click();
  await page.getByLabel('Chat message').fill('How is my bench press?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  // The first agent turn compiles the agent modules on a cold server, so allow longer.
  await expect(page.getByText('Your bench press is up 15 lb. Keep going!')).toBeVisible({ timeout: 30_000 });
});

test('assistant runs a scripted tool call against the fake food database', async ({ seededPage: page, scriptAssistant }) => {
  scriptAssistant([
    { toolCalls: [{ toolName: 'search_foods', input: { query: 'chicken breast' } }] },
    { text: 'Chicken breast, roasted has 31 g protein per 100 g.' },
  ]);
  await page.goto('/');

  await page.getByRole('button', { name: 'Open Peak chat' }).click();
  await page.getByLabel('Chat message').fill('How much protein is in chicken breast?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(page.getByText('Chicken breast, roasted has 31 g protein per 100 g.')).toBeVisible({ timeout: 30_000 });
});
