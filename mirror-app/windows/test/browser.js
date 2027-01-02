// 本物のブラウザーで画面側を動かすための共通部品。
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { startAppServer } from '../src/app-server.js';

export async function launch(t) {
  const ui = (name) => readFileSync(new URL(`../ui/${name}`, import.meta.url), 'utf8');
  const app = await startAppServer({ files: { html: ui('index.html'), js: ui('app.js'), sps: ui('sps.js') } });
  const browser = await chromium.launch(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH } : { channel: process.env.BROWSER_CHANNEL ?? 'msedge' });
  t.after(async () => { await browser.close(); app.close(); });
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 760 } })).newPage();
    page.setDefaultTimeout(10_000);
    page.on('console', (message) => console.log('[page]', message.text()));
    page.on('pageerror', (error) => console.log('[page error]', error));
    await page.goto(app.url);
    return page;
  };
  return { app, open };
}

/** 左上だけ白い320x180の静止画1枚。並べ替えの有無の情報(VUI)がないHigh Profile。 */
export const STILL_FRAME = 'AQIACmdkAAystgoM/OgABmjqw8siwAAAAFRliIQK//72c3wKa0czlS4Fdvdmo+XQkuX4nJZeuSOuHix0gYgyer17vm1x+pgf4AAC9B5is6wWwfMAGeF/f8GKr9pNBj8tyQc7+luwIIADyp+73aE=';

/**
 * 同じ絵のBaseline Profile。Android 5.1のソフト処理のデコーダーは、High Profileに対応していない。
 * 続けて送るキーフレームは番号(idr_pic_id)が違う必要があるので、交互に使う2枚。
 */
export const STILL_FRAMES_BASELINE = [
  'AQIAGGdCwAzcFBn58BEAAAMAAQAAAwAyDxQrgAAFaM4PLIAAAADZZYiEBLyYoAA3hScnJycnJycnJ+H/+HooAAr6+Tk5OTk5OTk5Ouuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuv/4/wQAsA4ABMAAgDWXd999999999QW1111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111114A==',
  'AQIAGGdCwAzcFBn58BEAAAMAAQAAAwAyDxQrgAAFaM4PLIAAAADZZYiCAS8mKAAN4UnJycnJycnJyfh//h6KAAK+vk5OTk5OTk5OTrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr/+P8EALgOAARAAwGsu7777777776gvrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrwA==',
];

/** 受信画面を、縦横sample等分した各マスの中央の色で返す。 */
export const colors = (page) => page.evaluate(() => {
  const canvas = document.getElementById('canvas');
  const context = canvas.getContext('2d');
  const at = (x, y) => [...context.getImageData(canvas.width * x, canvas.height * y, 1, 1).data.slice(0, 3)]
    .map((value) => (value > 128 ? 1 : 0)).join('');
  return { size: [canvas.width, canvas.height], corners: [at(.25, .25), at(.75, .25), at(.25, .75), at(.75, .75)] };
});

export async function waitFor(check, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out; last: ${last}`);
}
