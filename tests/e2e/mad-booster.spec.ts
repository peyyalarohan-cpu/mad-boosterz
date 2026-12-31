import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

async function mockDisplayAudio(page: Page) {
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getDisplayMedia?.bind(navigator.mediaDevices);
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: async () => {
        const ctx = new AudioContext();
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        const destination = ctx.createMediaStreamDestination();
        gain.gain.value = 0.04;
        oscillator.frequency.value = 440;
        oscillator.connect(gain).connect(destination);
        oscillator.start();
        const canvas = document.createElement('canvas');
        canvas.width = 2; canvas.height = 2;
        const video = canvas.captureStream(1).getVideoTracks()[0];
        return new MediaStream([destination.stream.getAudioTracks()[0], video]);
      },
    });
    (window as any).__originalGetDisplayMedia = original;
  });
}

async function createHost(page: Page) {
  await mockDisplayAudio(page);
  await page.goto('/host');
  await page.getByLabel('Room Name').fill('E2E Mad Booster');
  await page.getByRole('button', { name: 'Create Room' }).click();
  await expect(page.getByText(/Room MB-/)).toBeVisible();
  const header = await page.getByText(/Room MB-/).first().textContent();
  const roomCode = header?.match(/MB-[A-Z0-9]{4}/)?.[0];
  if (!roomCode) throw new Error('Room code not found');
  return roomCode;
}

async function joinListener(browser: Browser, roomCode: string, index: number): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/join/${roomCode}`);
  await page.getByLabel('Device Name').fill(`Listener ${index}`);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByRole('button', { name: 'Enable Speaker' })).toBeVisible();
  await page.getByRole('button', { name: 'Enable Speaker' }).click();
  await expect(page.getByText('SPEAKER READY')).toBeVisible();
  return { context, page };
}

test('1 Host + 5 listeners join, unlock audio, receive controls and survive a listener reconnect', async ({ page, browser }) => {
  const roomCode = await createHost(page);
  const listeners: Array<{ context: BrowserContext; page: Page }> = [];
  for (let i = 1; i <= 5; i += 1) listeners.push(await joinListener(browser, roomCode, i));
  await expect(page.getByText('5 / 50')).toBeVisible();

  await page.getByRole('button', { name: 'Start Broadcast' }).click();
  await page.getByRole('button', { name: /Share System/ }).click();
  await expect(page.getByText('Receiving audio')).toBeVisible();

  const first = listeners[0].page;
  await expect(first.getByText('● LIVE')).toBeVisible({ timeout: 30_000 });

  await listeners[0].context.setOffline(true);
  await expect(first.getByText(/RECONNECTING/)).toBeVisible();
  await listeners[0].context.setOffline(false);
  await expect(first.getByText('SPEAKER READY')).toBeVisible({ timeout: 30_000 });

  for (const listener of listeners) await listener.context.close();
});

test('@10-listeners 1 Host + 10 listeners can join the same room', async ({ page, browser }) => {
  const roomCode = await createHost(page);
  const listeners = [];
  for (let i = 1; i <= 10; i += 1) listeners.push(await joinListener(browser, roomCode, i));
  await expect(page.getByText('10 / 50')).toBeVisible({ timeout: 30_000 });
  for (const listener of listeners) await listener.context.close();
});
