#!/usr/bin/env node
// Upload a file to Google Drive through the Drive web UI with Playwright.
// Session cookies come from the operator's Firefox profile (snap cookies.sqlite).
//
//   node gdrive-upload.mjs <file> [--headed] [--name NAME]
//
// Prints the uploaded file id and its https://drive.google.com/file/d/<id>/view link.
import { createRequire } from 'node:module';
const require = createRequire('/home/memphis/worktrees/memphis-iphone/apps/memphis-phone/');
const { chromium } = require('playwright');
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
if (!file) { console.error('usage: gdrive-upload.mjs <file> [--headed] [--name NAME]'); process.exit(2); }
const headed = args.includes('--headed');
const nameIdx = args.indexOf('--name');
const wantName = nameIdx >= 0 ? args[nameIdx + 1] : path.basename(file);
if (!fs.existsSync(file)) { console.error(`no such file: ${file}`); process.exit(2); }

// --- cookies from Firefox snap profile -------------------------------------
const FF = `${process.env.HOME}/snap/firefox/common/.mozilla/firefox/itvndqs1.default/cookies.sqlite`;
const cookieJson = execFileSync('python3', ['-c', `
import sqlite3, json, shutil, tempfile, os
src = ${JSON.stringify(FF)}
tmp = os.path.join(tempfile.mkdtemp(), 'cookies.sqlite')
shutil.copy2(src, tmp)
for ext in ('-wal', '-shm'):
    if os.path.exists(src + ext):
        shutil.copy2(src + ext, tmp + ext)
c = sqlite3.connect(tmp)
same = {0: 'None', 1: 'Lax', 2: 'Strict'}
out = []
for host, name, value, expiry, secure, http, ss in c.execute(
        "select host, name, value, expiry, isSecure, isHttpOnly, sameSite from moz_cookies "
        "where host like '%google.com%' or host like '%googleusercontent.com%'"):
    out.append({'name': name, 'value': value, 'domain': host, 'path': '/',
                'expires': expiry / 1000.0 if expiry else -1,
                'secure': bool(secure), 'httpOnly': bool(http),
                'sameSite': same.get(ss, 'Lax')})
print(json.dumps(out))
`], { maxBuffer: 64 * 1024 * 1024 }).toString();
const cookies = JSON.parse(cookieJson);
console.log(`cookies: ${cookies.length} google ones`);
const hasSid = cookies.some(c => c.name === 'SID');
if (!hasSid) { console.error('no SID cookie — log in to Google in Firefox first'); process.exit(3); }

// --- drive upload ----------------------------------------------------------
const browser = await chromium.launch({ headless: !headed });
const ctx = await browser.newContext({ locale: 'pl-PL', viewport: { width: 1440, height: 900 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

try {
  await page.goto('https://drive.google.com/drive/my-drive', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  log('title:', await page.title());
  if (/Zaloguj|Sign in|accounts\.google\.com/.test(page.url())) {
    throw new Error(`not logged in (url: ${page.url()})`);
  }

  // upload target file under a stable name next to it
  let uploadPath = path.resolve(file);
  if (wantName !== path.basename(file)) {
    uploadPath = path.join(fs.mkdtempSync('/tmp/gdlu-'), wantName);
    fs.copyFileSync(file, uploadPath);
  }

  // "Nowy" button (pl: Nowy, en: New)
  const newBtn = page.locator('button:has-text("Nowy"), button:has-text("New")').first();
  await newBtn.waitFor({ state: 'visible', timeout: 30000 });
  await newBtn.click();
  // menuitem "Prześlij plik" — li elements overlay the text, so match the role
  const item = page.locator('li:has-text("Prześlij plik"), li:has-text("File upload")').first();
  await item.waitFor({ state: 'visible', timeout: 15000 });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 15000 }),
    item.click(),
  ]);
  log('chooser open; setting', uploadPath);
  await chooser.setFiles(uploadPath);

  // progress chip: "Przesyłam 1 element" / "Uploading 1 item", then "1 element przesłano" / done
  const uploading = /Przesyłam \d+ element|Uploading \d+ item/;
  await page.getByText(uploading).first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => log('progress chip not seen (fast file?)'));
  await page.waitForFunction((src) => !new RegExp(src).test(globalThis.document.body.innerText), uploading.source, { timeout: 600000 });
  log('upload finished');

  // find the id: the newest row on the Recent page whose label starts with our name
  await page.goto('https://drive.google.com/drive/recent', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  let id = null;
  for (let i = 0; i < 20 && !id; i++) {
    const rows = await page.$$eval('[data-id]', els => els.map(e => ({ id: e.getAttribute('data-id'), label: e.getAttribute('aria-label') || '' })));
    const hit = rows.find(r => r.label.startsWith(wantName + ' ') || r.label === wantName);
    if (hit) id = hit.id;
    else await page.waitForTimeout(1500);
  }
  if (!id) {
    await page.screenshot({ path: '/tmp/gdrive-upload-fail.png' });
    throw new Error('uploaded, but the file did not show up on the Recent page (screenshot: /tmp/gdrive-upload-fail.png)');
  }
  log('id:', id);
  console.log(`https://drive.google.com/file/d/${id}/view`);
} catch (e) {
  await page.screenshot({ path: '/tmp/gdrive-upload-fail.png' }).catch(() => {});
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
