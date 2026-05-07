import { test, expect } from './fixtures';

test('loads SPA home while authenticated', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toBeVisible();
});

