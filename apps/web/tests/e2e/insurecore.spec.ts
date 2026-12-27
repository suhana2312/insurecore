import { expect, test } from '@playwright/test';

test('login page renders branded UI, password toggle, remember me, and forgot password link', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to your account' })).toBeVisible();
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show password' })).toBeVisible();
  await expect(page.getByLabel(/Remember me/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Register/i })).toBeVisible();
});

test('policyholder cannot access admin dashboard and gets 403 UI when live', async ({ page }) => {
  test.skip(!process.env.E2E_LIVE, 'Set E2E_LIVE=1 with API and web running to execute full live E2E flow');
  await page.goto('/login');
  await page.getByLabel('Email address').fill('alice@insurecore.test');
  await page.getByLabel('Password', { exact: true }).fill(process.env.DEMO_PASSWORD || 'InsureCore!2026');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL('/');
  await page.goto('/admin');
  await expect(page.getByText('403 — Access Denied')).toBeVisible();
});
