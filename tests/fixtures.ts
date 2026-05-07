import { test as base, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';

const sessionStoragePath = path.resolve(
  __dirname,
  '..',
  'playwright',
  '.auth',
  'sessionStorage.json',
);

export const test = base.extend({
  context: async ({ context, baseURL }, use) => {
    if (!baseURL) {
      throw new Error('Playwright baseURL must be configured to replay sessionStorage');
    }

    if (!fs.existsSync(sessionStoragePath)) {
      throw new Error(
        `Missing ${sessionStoragePath}. Run the setup project first to generate auth state.`,
      );
    }

    const entries = JSON.parse(fs.readFileSync(sessionStoragePath, 'utf-8')) as Record<
      string,
      string
    >;
    const origin = new URL(baseURL).origin;

    await context.addInitScript(
      ({ serializedEntries, allowedOrigin }) => {
        if (window.location.origin !== allowedOrigin) {
          return;
        }

        for (const [key, value] of Object.entries(serializedEntries)) {
          window.sessionStorage.setItem(key, value);
        }
      },
      { serializedEntries: entries, allowedOrigin: origin },
    );

    await use(context);
  },
});

export { expect };
