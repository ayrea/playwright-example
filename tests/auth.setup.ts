import { test as setup, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';

const stateDir = path.resolve(__dirname, '..', 'playwright', '.auth');
const storageStatePath = path.join(stateDir, 'storageState.json');
const sessionStoragePath = path.join(stateDir, 'sessionStorage.json');

setup('authenticate via MSAL', async ({ page, context }) => {
  const username = process.env.AZURE_USERNAME;
  const password = process.env.AZURE_PASSWORD;

  if (!username || !password) {
    throw new Error('AZURE_USERNAME and AZURE_PASSWORD must be set in .env');
  }

  fs.mkdirSync(stateDir, { recursive: true });

  await page.goto('/');

  // Enable this if your app requires clicking a button before redirecting to Entra ID.
  // await page.getByRole('button', { name: /sign in/i }).click();

  await page.locator('input[type="email"]').fill(username);
  await page.locator('input[type="submit"]').click();
  await page.locator('input[type="password"]').fill(password);
  await page.locator('input[type="submit"]').click();

  // Optional "Stay signed in?" prompt.
  const staySignedInNo = page.locator('#idBtn_Back');
  if (await staySignedInNo.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await staySignedInNo.click();
  }

  await page.waitForURL(`${process.env.SPA_BASE_URL}/**`);
  await expect(page.locator('body')).toBeVisible();

  await context.storageState({ path: storageStatePath });

  const sessionEntries = await page.evaluate(() => {
    const result: Record<string, string> = {};
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key) {
        result[key] = window.sessionStorage.getItem(key) ?? '';
      }
    }
    return result;
  });

  fs.writeFileSync(sessionStoragePath, JSON.stringify(sessionEntries, null, 2));
});
