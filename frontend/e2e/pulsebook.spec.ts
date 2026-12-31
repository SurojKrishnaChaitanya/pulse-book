import { expect, test, type Page } from '@playwright/test';
import {
  E2E_API,
  E2E_ADMIN_EMAIL,
  E2E_ADMIN_PASSWORD,
  createDoctorApi,
  createPatientApi,
} from './helpers';

async function loginUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Wait for login redirect so subsequent page.goto calls never abort /auth/login.
  await expect(page).not.toHaveURL(/\/login$/);
}

test.describe('PulseBook E2E (pulsebook_e2e_test, HOLD_TTL_SECONDS=4)', () => {
  test('patient books end-to-end, reload restores countdown, no token in localStorage, and cancel frees slot', async ({
    page,
    request,
  }) => {
    const doc = await createDoctorApi(request, {
      fullName: 'Dr. EndToEnd',
      specialty: 'Cardiology',
      timezone: 'UTC',
    });
    const pat = await createPatientApi(request);

    await loginUi(page, pat.email, pat.password);
    await expect(page).toHaveURL(/\/doctors$/);

    // Ensure access token is NEVER written to localStorage.
    const lsKeys = await page.evaluate(() => Object.keys(localStorage));
    expect(lsKeys).toEqual([]);

    await page.getByRole('link', { name: 'View available slots' }).first().click();
    await expect(page).toHaveURL(new RegExp(`/doctors/${doc.id}$`));

    // Pick a slot several hours ahead so cancelling stays well outside the 120-min window.
    const firstSlot = page.locator('[data-slot-start]').nth(8);
    await expect(firstSlot).toBeVisible();
    const chosenStart = await firstSlot.getAttribute('data-slot-start');
    expect(chosenStart).toBeTruthy();

    await firstSlot.click();
    await expect(page.getByTestId('hold-countdown')).toBeVisible();

    // Reload mid-hold restores the active hold and countdown from the server.
    await page.reload();
    await expect(page.getByText('You have an active hold')).toBeVisible();
    await expect(page.getByTestId('hold-countdown')).toBeVisible();

    await page.getByLabel('Visit reason (optional)').fill('Annual checkup');
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page).toHaveURL(/\/bookings$/);
    await expect(page.locator('article').getByText('CONFIRMED').first()).toBeVisible();

    // Cancel booking and verify slot is freed again.
    await page.getByRole('button', { name: 'Cancel booking' }).first().click();
    await expect(page.locator('article').getByText('CANCELLED').first()).toBeVisible();

    await page.goto(`/doctors/${doc.id}`);
    await expect(page.locator(`[data-slot-start="${chosenStart}"]`)).toBeVisible();
  });

  test('second browser context sees held slot disappear live and gets friendly conflict on race', async ({
    browser,
    request,
  }) => {
    const doc = await createDoctorApi(request, { fullName: 'Dr. LiveSync', timezone: 'UTC' });
    const p1 = await createPatientApi(request);
    const p2 = await createPatientApi(request);

    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const page1 = await ctx1.newPage();
    const page2 = await ctx2.newPage();

    try {
      await loginUi(page1, p1.email, p1.password);
      await loginUi(page2, p2.email, p2.password);

      await page1.goto(`/doctors/${doc.id}`);
      await page2.goto(`/doctors/${doc.id}`);

      const slotBtn1 = page1.locator('[data-slot-start]').nth(3);
      await expect(slotBtn1).toBeVisible();
      const targetStart = await slotBtn1.getAttribute('data-slot-start');
      expect(targetStart).toBeTruthy();

      const slotBtn2 = page2.locator(`[data-slot-start="${targetStart}"]`);
      await expect(slotBtn2).toBeVisible();

      // Patient 1 holds -> Patient 2 sees slot vanish live over Socket.io!
      await slotBtn1.click();
      await expect(page1.getByTestId('hold-countdown')).toBeVisible();
      await expect(slotBtn2).toHaveCount(0);

      // Patient 2 tries to hold the same slot via API -> gets friendly conflict.
      const conflictRes = await request.post(`${E2E_API}/bookings/hold`, {
        headers: {
          Authorization: `Bearer ${p2.token}`,
          'Idempotency-Key': crypto.randomUUID(),
        },
        data: { doctorId: doc.id, startTime: targetStart },
      });
      expect(conflictRes.status()).toBe(409);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });

  test('hold expires with short TTL and UI recovers cleanly', async ({ page, request }) => {
    const doc = await createDoctorApi(request, { fullName: 'Dr. Expiry', timezone: 'UTC' });
    const pat = await createPatientApi(request);

    await loginUi(page, pat.email, pat.password);
    await page.goto(`/doctors/${doc.id}`);

    const slotBtn = page.locator('[data-slot-start]').nth(4);
    await expect(slotBtn).toBeVisible();
    const targetStart = await slotBtn.getAttribute('data-slot-start');
    await slotBtn.click();
    await expect(page.getByTestId('hold-countdown')).toBeVisible();

    // Wait for HOLD_TTL_SECONDS=4 expiry and UI recovery.
    await expect(page.getByText(/hold expired/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(`[data-slot-start="${targetStart}"]`)).toBeVisible({
      timeout: 10_000,
    });
  });

  test('doctor adds availability, admin verifies doctor, and role-guarded routes redirect', async ({
    page,
    request,
  }) => {
    const pendingDoc = await createDoctorApi(request, {
      fullName: 'Dr. Pending Queue',
      specialty: 'Dermatology',
      timezone: 'UTC',
      verify: false,
      withDailyRule: false,
    });
    const pat = await createPatientApi(request);

    // Patient redirected away from admin and doctor routes.
    await loginUi(page, pat.email, pat.password);
    await page.goto('/admin/doctors');
    await expect(page).toHaveURL(/\/doctors$/);
    await page.goto('/doctor');
    await expect(page).toHaveURL(/\/doctors$/);

    // Doctor signs in, adds availability rule, and is redirected away from admin routes.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await loginUi(page, pendingDoc.email, pendingDoc.password);
    await expect(page).toHaveURL(/\/doctor$/);
    await page.getByLabel('Start').first().fill('09:00');
    await page.getByLabel('End').first().fill('12:00');
    await page.getByRole('button', { name: 'Add rule' }).click();
    await expect(page.getByText('Availability rule added.')).toBeVisible();
    await expect(page.getByText('09:00–12:00')).toBeVisible();

    await page.goto('/admin/doctors');
    await expect(page).toHaveURL(/\/doctor$/);

    // Admin signs in and verifies the pending doctor.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await loginUi(page, E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/admin\/doctors$/);
    const pendingCard = page.locator('article', { hasText: 'Dr. Pending Queue' });
    await expect(pendingCard).toBeVisible();
    await pendingCard.getByRole('button', { name: 'Verify' }).click();
    await expect(pendingCard).toHaveCount(0);
  });

  test('America/New_York browser viewing Asia/Kolkata doctor shows converted times', async ({
    browser,
    request,
  }) => {
    const doc = await createDoctorApi(request, {
      fullName: 'Dr. Mumbai IST',
      timezone: 'Asia/Kolkata',
      withMondayRule: true,
    });
    const pat = await createPatientApi(request, { timezone: 'America/New_York' });

    const nyContext = await browser.newContext({ timezoneId: 'America/New_York' });
    const page = await nyContext.newPage();
    try {
      await loginUi(page, pat.email, pat.password);
      await page.goto(`/doctors/${doc.id}`);
      await expect(page.getByText('America/New_York').first()).toBeVisible();
      await expect(page.getByText('Asia/Kolkata').first()).toBeVisible();
      // Monday 09:00 IST (03:30Z) should appear as a clinic label next to its converted NY time.
      await expect(page.getByText('09:00 clinic').first()).toBeVisible();
    } finally {
      await nyContext.close();
    }
  });
});
