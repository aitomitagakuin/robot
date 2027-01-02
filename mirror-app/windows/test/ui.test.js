import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import test from 'node:test';
import { WebSocket } from 'ws';
import { STILL_FRAME, colors, launch, waitFor } from './browser.js';

mkdirSync('dist/shots', { recursive: true });

test('画面を選んで送り、もう一方の画面に正しく映る', { timeout: 90_000 }, async (t) => {
  const { open } = await launch(t);
  const receiver = await open();
  await receiver.screenshot({ path: 'dist/shots/home.png' });
  await receiver.click('#goReceive');
  await receiver.waitForSelector('#waitingBody:not([hidden])');
  const code = await receiver.textContent('#code');
  assert.match(code, /^\d{6}$/);
  await receiver.screenshot({ path: 'dist/shots/receive.png' });

  const sender = await open();
  // 画面の選択ダイアログの代わりに、四隅の色が違う静止画を渡す
  await sender.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1280; canvas.height = 720;
      const context = canvas.getContext('2d');
      const stream = canvas.captureStream();
      [['#f00', 0, 0], ['#0f0', 640, 0], ['#00f', 0, 360], ['#fff', 640, 360]].forEach(([color, x, y]) => {
        context.fillStyle = color;
        context.fillRect(x, y, 640, 360);
      });
      return stream;
    };
  });
  await sender.click('#goSend');
  await sender.click('#choose summary');
  await sender.fill('#address', `127.0.0.1${/:\d+/.exec(await receiver.textContent('#addresses'))?.[0] ?? ''}`);

  await sender.fill('#codeInput', code === '000000' ? '111111' : '000000');
  await sender.click('#check');
  await sender.waitForSelector('#checkError:not([hidden])');
  await sender.screenshot({ path: 'dist/shots/send.png' });

  await sender.fill('#codeInput', code);
  await sender.click('#check');
  await sender.click('#start');
  const expected = { size: [1280, 720], corners: ['100', '010', '001', '111'] };
  await waitFor(async () => {
    assert.deepEqual(await colors(receiver), expected);
    return true;
  });
  await receiver.mouse.move(300, 300);
  await receiver.screenshot({ path: 'dist/shots/showing.png' });

  // 画面が静止していても、回転がすぐ反映される
  await receiver.click('#rotate');
  await waitFor(async () => {
    assert.deepEqual(await colors(receiver), { size: [720, 1280], corners: ['001', '100', '111', '010'] });
    return true;
  });

  await receiver.mouse.move(310, 310);
  await receiver.click('#disconnect');
  await sender.waitForSelector('#ended:not([hidden])');
  await receiver.waitForSelector('#waitingBody', { state: 'visible' });
});

test('SPSに並べ替えなしの印を付けても、静止画1枚を正しく表示できる', async (t) => {
  const { open } = await launch(t);
  const page = await open();
  const sets = await page.evaluate((frame) => {
    const bytes = Uint8Array.from(atob(frame), (char) => char.charCodeAt(0));
    viewer.receive(bytes.buffer);
    const [sps] = unpackFrame(bytes.buffer).parameterSets;
    const once = withoutReordering(sps);
    return { sps: [...sps], once: [...once], twice: [...withoutReordering(once)] };
  }, STILL_FRAME);
  assert.notDeepEqual(sets.once, sets.sps);
  assert.deepEqual(sets.twice, sets.once);
  await waitFor(async () => {
    assert.deepEqual(await colors(page), { size: [320, 180], corners: ['111', '000', '000', '000'] });
    return true;
  });
});

test('合言葉のない接続や、他のサイトからの接続を拒否する', async (t) => {
  const { app } = await launch(t);
  const { origin, host, hash } = new URL(app.url);
  const token = hash.slice(1);
  const connects = (url, from) => new Promise((resolve) => {
    const socket = new WebSocket(url, { origin: from });
    socket.on('open', () => { socket.close(); resolve(true); });
    socket.on('error', () => resolve(false));
  });
  assert.equal(await connects(`ws://${host}/?token=${token}`, origin), true);
  assert.equal(await connects(`ws://${host}/?token=x`, origin), false);
  assert.equal(await connects(`ws://${host}/?token=${token}`, 'https://example.com'), false);
});

test('開いた直後、アプリ本体とつながる前にボタンを押しても受信が始まる', { timeout: 60_000 }, async (t) => {
  const { open } = await launch(t);
  const page = await open();
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    globalThis.stateAtClick = socket.readyState;
    document.getElementById('goReceive').click();
  }));
  await page.reload();
  assert.equal(await page.evaluate(() => stateAtClick), 0, 'つながる前に押せていない');
  await page.waitForSelector('#waitingBody:not([hidden])');
  assert.match(await page.textContent('#code'), /^\d{6}$/);
});
