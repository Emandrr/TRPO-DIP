import { expect, test, type Page, type Route } from '@playwright/test';

const patientId = '11111111-1111-1111-1111-111111111111';
const recordId = '22222222-2222-2222-2222-222222222222';

function session(role: 'Patient' | 'Doctor') {
  return {
    accessToken: 'test',
    refreshToken: 'test',
    accessTokenExpiresAt: '2099-01-01T00:00:00.000Z',
    mustChangePassword: false,
    role,
    userId: role === 'Doctor' ? '33333333-3333-3333-3333-333333333333' : patientId,
  };
}

async function signIn(page: Page, role: 'Patient' | 'Doctor') {
  await page.addInitScript((value) => {
    localStorage.setItem('saekg.auth', JSON.stringify(value));
  }, session(role));
}

async function mockApi(page: Page) {
  const report = {
    id: '44444444-4444-4444-4444-444444444444',
    recordId,
    lead: 'II',
    status: 'Pending',
    startedAt: '2026-01-01T08:00:00',
    endedAt: '2026-01-01T08:00:10',
    durationSec: 10,
    unusablePercent: 0,
    summary: {
      hrMean: 72,
      hrMin: 70,
      hrMax: 74,
      rrMean: 833,
      qtcMean: 400,
      rAmpMean: 1,
      cyclesTotal: 12,
      cyclesUndetermined: 0,
    },
    gaps: [],
    anomalies: [],
    predictions: [{ code: 'SINUS_TACH', title: 'Синусовая тахикардия', probability: 0.91 }],
    model: {
      rhythm: {
        states: ['Brady', 'Normal', 'Tachy'],
        transitions: [
          [0.5, 0.3, 0.2],
          [0.1, 0.8, 0.1],
          [0.2, 0.2, 0.6],
        ],
        stationary: [0.2, 0.6, 0.2],
        steps: 11,
      },
      variability: {
        sdnnMs: 42.5,
        rmssdMs: 30.2,
        pnn50: 0.12,
        sd1Ms: 21.4,
        sd2Ms: 55.1,
        qtcFridericia: 400,
        qtcFramingham: 410.2,
        qtcHodges: 405.5,
      },
    },
  };

  await page.route('**/api/**', async (route: Route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/devices')) {
      await route.fulfill({
        json: [{ id: 'd1', name: 'Holter A', serialNumber: 'SN-100', model: 'M1', description: null }],
      });
      return;
    }
    if (url.includes('/signal')) {
      await route.fulfill({ json: [] });
      return;
    }
    if (url.includes('/report')) {
      await route.fulfill({ json: report });
      return;
    }
    if (url.includes('/api/v1/ecg-records/') && !url.includes('/reanalyze')) {
      await route.fulfill({
        json: {
          id: recordId,
          patientId,
          deviceId: 'd1',
          uploadedAt: '2026-01-01T08:00:00Z',
          originalFilename: 'ecg.csv',
          sampleCount: 2500,
          startedAt: '2026-01-01T08:00:00',
          endedAt: '2026-01-01T08:00:10',
          status: 'Done',
          failureCode: null,
          unusableRatio: 0,
          rawPurged: false,
        },
      });
      return;
    }
    await route.fulfill({ status: 204, body: '' });
  });
}

test.describe('Analysis UI', () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'UI once on chromium');
  });

  test('upload page has a neural-network checkbox', async ({ page }) => {
    await signIn(page, 'Patient');
    await mockApi(page);
    await page.goto('/patient/upload');
    const box = page.getByRole('checkbox', { name: 'Прогноз заболеваний нейросетью' });
    await expect(box).toBeVisible();
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(box).toBeChecked();
  });

  test('doctor report shows the network score and the math model', async ({ page }) => {
    await signIn(page, 'Doctor');
    await mockApi(page);
    await page.goto(`/doctor/patients/${patientId}/ecg/${recordId}`);
    const network = page.getByRole('checkbox', { name: 'Прогноз заболеваний нейросетью' });
    await expect(network).toBeVisible();
    await network.check();
    const pending = page.waitForRequest((req) => req.url().includes('/reanalyze'));
    await page.getByRole('button', { name: 'Повторить анализ' }).click();
    expect((await pending).url()).toContain('useNeuralNetwork=true');
    await expect(page.getByText('Синусовая тахикардия')).toBeVisible();
    await expect(page.getByText('91.0 %')).toBeVisible();
    await expect(page.getByText('Марковская модель ритма')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Брадикардия' })).toBeVisible();
    await expect(page.getByText('SDNN, мс')).toBeVisible();
    await expect(page.getByText('42.5')).toBeVisible();
    await expect(page.getByText('QTc Фридеричиа, мс')).toBeVisible();
  });

  test('patient report shows the same analysis blocks', async ({ page }) => {
    await signIn(page, 'Patient');
    await mockApi(page);
    await page.goto(`/patient/ecg/${recordId}`);
    await expect(page.getByText('Прогноз нейросети')).toBeVisible();
    await expect(page.getByText('Математическая модель')).toBeVisible();
    await expect(page.getByText('QTc Ходжеса, мс')).toBeVisible();
  });
});
