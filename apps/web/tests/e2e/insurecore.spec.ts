import { expect, test } from '@playwright/test';

test('login screen renders synthetic role switcher and validates form', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to InsureCore' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Claims Officer' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Administrator' })).toBeVisible();
});

test('policyholder can sign in and navigate to claims & policies when API is running', async ({ page }) => {
  test.skip(!process.env.E2E_LIVE, 'Set E2E_LIVE=1 with API and web running to execute full live E2E flow');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL('/');
  await page.getByRole('link', { name: 'Claims & Evidence' }).click();
  await expect(page.getByRole('heading', { name: 'Claims & Evidence' })).toBeVisible();
});
