---
name: Playwright MSAL Auth Setup
overview: Set up Playwright to test an MSAL-protected React SPA in system Chrome, with a one-time UI-driven Microsoft Entra ID sign-in in global setup that snapshots BOTH the standard storage state (cookies + localStorage) AND a separate sessionStorage dump, then replays both into every test context via a custom fixture so MSAL tokens are available across all test files.
todos:
  - id: gitignore
    content: Add .env to .gitignore so credentials never get committed
    status: completed
  - id: env_template
    content: Populate .env with AZURE_USERNAME, AZURE_PASSWORD, SPA_BASE_URL placeholders
    status: completed
  - id: package_scripts
    content: Add convenience npm scripts (test, test:headed) to package.json
    status: completed
  - id: playwright_config
    content: "Update playwright.config.ts: load dotenv, set baseURL, add setup project, make Chrome project depend on setup with storageState"
    status: completed
  - id: auth_setup
    content: Create tests/auth.setup.ts that drives the Entra ID login UI and writes both storageState.json and sessionStorage.json under playwright/.auth/
    status: completed
  - id: fixtures
    content: Create tests/fixtures.ts exporting a custom test fixture that replays sessionStorage.json into every context via addInitScript scoped to the SPA origin
    status: completed
  - id: example_test
    content: Update tests/example.spec.ts to import from ./fixtures and demonstrate an authenticated smoke check
    status: completed
isProject: false
---

## Why sessionStorage alone won't work

- Playwright's built-in `storageState` persists only **cookies and `localStorage`** ([Playwright auth docs](https://playwright.dev/docs/auth)). It does not save `sessionStorage`.
- `sessionStorage` is scoped per browser context. Each Playwright test file spins up a fresh context, so a sessionStorage value written in global setup is gone by the time the tests run.
- `@azure/msal-browser` defaults to `cacheLocation: "sessionStorage"`, so the MSAL tokens land exactly in the bucket Playwright doesn't preserve.

**Solution:** snapshot sessionStorage manually during global setup and replay it in a custom fixture. Combined with Playwright's normal `storageState`, every test starts already authenticated without re-running the login flow.

## Architecture

```mermaid
sequenceDiagram
    participant Runner as Playwright Runner
    participant Setup as auth.setup.ts (setup project)
    participant Ctx as Browser Context
    participant SPA as Deployed SPA
    participant Entra as login.microsoftonline.com
    participant Disk as playwright/.auth/

    Runner->>Setup: run setup project first
    Setup->>Ctx: launch fresh context
    Setup->>SPA: goto baseURL
    SPA->>Entra: MSAL redirects for login
    Setup->>Entra: fill username + password from .env
    Entra->>SPA: redirect with auth code
    SPA->>Ctx: MSAL writes tokens to sessionStorage
    Setup->>Disk: storageState.json (cookies + localStorage)
    Setup->>Disk: sessionStorage.json (manual snapshot)

    Runner->>Runner: run Google Chrome project (depends on setup)
    loop each test
        Runner->>Ctx: new context with storageState.json
        Ctx->>Ctx: addInitScript replays sessionStorage.json
        Ctx->>SPA: goto baseURL \u2014 MSAL finds cached tokens
        Ctx->>SPA: test assertions run authenticated
    end
```

## Note on the "install MSAL packages" requirement

For a **UI-driven** sign-in we do **not** need to install `@azure/msal-browser` or `@azure/msal-node` in this test project. MSAL already lives inside your SPA; Playwright just drives the SPA's existing flow and snapshots whatever MSAL puts in storage. Skipping these packages keeps the harness independent of your app's MSAL version (the cache key/value layout is internal to MSAL and changes between versions, which is exactly what we want to avoid coupling to). If you'd still like them installed for some reason, say so and I'll add them.

## Files to change

- [.env](.env) — populate with sign-in credentials and SPA URL (template only; user fills real values):
  ```
  AZURE_USERNAME=
  AZURE_PASSWORD=
  SPA_BASE_URL=
  ```
- [.gitignore](.gitignore) — add `.env` (currently it only ignores `playwright/.auth/` and reports). Auth artifacts directory is already covered.
- [package.json](package.json) — `dotenv` is already a dep; no new packages required. Add convenience scripts (`test`, `test:headed`).
- [playwright.config.ts](playwright.config.ts) — load `.env` via `dotenv`, set `use.baseURL` from `SPA_BASE_URL`, define a `setup` project that runs `**/*.setup.ts`, and make the `Google Chrome` project depend on it with `storageState: 'playwright/.auth/storageState.json'`. Key snippet:
  ```ts
  projects: [
    { name: 'setup', testMatch: /.*\.setup\.ts/ },
    {
      name: 'Google Chrome',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        baseURL: process.env.SPA_BASE_URL,
        storageState: 'playwright/.auth/storageState.json',
      },
      dependencies: ['setup'],
    },
  ],
  ```
- `tests/auth.setup.ts` (new) — the UI-driven login. Outline:

  ```ts
  import { test as setup, expect } from "@playwright/test";
  import path from "path";
  import fs from "fs";

  const STATE_DIR = path.resolve(__dirname, "..", "playwright", ".auth");
  const STORAGE_STATE = path.join(STATE_DIR, "storageState.json");
  const SESSION_STORAGE = path.join(STATE_DIR, "sessionStorage.json");

  setup("authenticate via MSAL", async ({ page, context }) => {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    await page.goto("/");
    // Trigger MSAL login if the SPA doesn't auto-redirect
    // await page.getByRole('button', { name: /sign in/i }).click();

    // Microsoft Entra ID login page (selectors are stable but may need tweaks)
    await page.locator("input[type=email]").fill(process.env.AZURE_USERNAME!);
    await page.locator("input[type=submit]").click();
    await page
      .locator("input[type=password]")
      .fill(process.env.AZURE_PASSWORD!);
    await page.locator("input[type=submit]").click();
    // Optional "Stay signed in?" prompt \u2014 click No to keep state minimal
    // await page.locator('#idBtn_Back').click();

    // Wait for the SPA to be back and MSAL to finish populating storage
    await page.waitForURL(`${process.env.SPA_BASE_URL}/**`);
    await expect(page.locator("body")).toBeVisible(); // replace with a real signed-in indicator

    await context.storageState({ path: STORAGE_STATE });
    const sessionEntries = await page.evaluate(() => {
      const out: Record<string, string> = {};
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i)!;
        out[k] = sessionStorage.getItem(k)!;
      }
      return out;
    });
    fs.writeFileSync(SESSION_STORAGE, JSON.stringify(sessionEntries, null, 2));
  });
  ```

- `tests/fixtures.ts` (new) — custom `test` that replays sessionStorage on every page in the context via `addInitScript`, scoped to the SPA origin so we don't leak data into the login domain:

  ```ts
  import { test as base, expect } from "@playwright/test";
  import fs from "fs";
  import path from "path";

  const SESSION_STORAGE = path.resolve(
    __dirname,
    "..",
    "playwright",
    ".auth",
    "sessionStorage.json",
  );

  export const test = base.extend({
    context: async ({ context, baseURL }, use) => {
      const entries = JSON.parse(fs.readFileSync(SESSION_STORAGE, "utf-8"));
      const origin = new URL(baseURL!).origin;
      await context.addInitScript(
        ({ entries, origin }) => {
          if (window.location.origin !== origin) return;
          for (const [k, v] of Object.entries(entries)) {
            window.sessionStorage.setItem(k, v as string);
          }
        },
        { entries, origin },
      );
      await use(context);
    },
  });
  export { expect };
  ```

- [tests/example.spec.ts](tests/example.spec.ts) — switch import to `./fixtures` and replace the placeholder with a quick signed-in smoke test (e.g. navigate to `/` and assert a known authenticated UI element).

## Caveats to flag up front

- **MFA / Conditional Access**: the UI flow assumes the test account has password-only sign-in. If MFA is enforced, the setup will hang on the second-factor prompt and we'll need to switch to a service-principal/managed-identity strategy or use a tenant exemption.
- **Token expiry**: the saved auth artifacts are good until the access token / refresh token expires (typically 1h / up to 90d). For long test runs, MSAL will silently refresh using the refresh token in localStorage/cookies, so this is usually fine. For CI, the setup project re-runs every invocation.
- **Login UI selectors**: Microsoft's login page selectors (`input[type=email]`, `input[type=password]`, `input[type=submit]`) are stable today but Microsoft does revise them; if a run breaks at sign-in, that's the first place to look.
- **The SPA's own "Sign in" button**: depending on whether your SPA auto-redirects unauthenticated users or shows a button, the first action in `auth.setup.ts` may need a `getByRole('button', { name: /sign in/i }).click()`. I've left it commented out for you to enable if needed.
