// Uses the installed app from a real Chrome: finds it, downloads a clip from the site and upscales it.
//   node browser_check.mjs <extension folder> [clip]
// With a clip, Chrome gives that to the app instead of downloading one, and is closed half way: the app must still finish.
// Runs in a throwaway profile. The app must be installed already.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const chrome = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const POST = 307827; // a small old clip: 640x480, 8 seconds
const dir = mkdtempSync(join(tmpdir(), 'sakuga-browser-'));
const downloads = join(dir, 'downloads');
mkdirSync(join(dir, 'Default'), { recursive: true });
mkdirSync(downloads);
// On a Mac, Chrome looks for apps inside its profile folder. Lend this one what the installer wrote in the normal one.
if (process.platform === 'darwin') symlinkSync(join(homedir(), 'Library/Application Support/Google/Chrome/NativeMessagingHosts'), join(dir, 'NativeMessagingHosts'));
writeFileSync(join(dir, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }));

const browser = spawn(chrome, ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${dir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const [, , , to, from] = browser.stdio;
const waiting = new Map();
let last = 0;
let text = '';
from.on('data', (d) => {
  text += d;
  for (let i; (i = text.indexOf('\0')) >= 0; text = text.slice(i + 1)) {
    const m = JSON.parse(text.slice(0, i));
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (w) m.error ? w.no(new Error(m.error.message)) : w.ok(m.result);
  }
});
const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
  waiting.set(++last, { ok, no });
  to.write(JSON.stringify({ id: last, method, params, sessionId }) + '\0');
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quit = async (code, words) => {
  console.log(words);
  await Promise.race([send('Browser.close').catch(() => {}), sleep(3000)]);
  process.exit(code);
};
setTimeout(() => quit(1, 'BAD took too long'), 150000);

try {
  const { id } = await send('Extensions.loadUnpacked', { path: resolve(process.argv[2]) });
  const { targetId } = await send('Target.createTarget', { url: `chrome-extension://${id}/src/popup.html` });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await sleep(2000);
  const run = async (js) => {
    const { result, exceptionDetails: bad } = await send('Runtime.evaluate', { expression: `(async () => ${js})()`, awaitPromise: true, returnByValue: true }, sessionId);
    if (bad) throw new Error(bad.exception?.description || bad.text);
    return result.value;
  };
  const app = await run(`(await chrome.runtime.sendMessage({ type: 'app' }))`);
  if (!app?.version) await quit(1, `BAD Chrome can't find the app: ${JSON.stringify(app)}`);
  console.log(`ok  Chrome found the app, version ${app.version}`);

  if (process.argv[3]) {
    const clip = resolve(process.argv[3]);
    const result = clip.replace(/\.mp4$/, ' (2x).mp4');
    await run(`(globalThis.port = chrome.runtime.connectNative('com.bettersearch.upscaler'), globalThis.said = {},
      port.onMessage.addListener((m) => { if (m.type === 'job' && m.id === 'check') said = m; }),
      port.postMessage(${JSON.stringify({ type: 'add', id: 'check', path: clip, scale: 2 })}))`);
    let said;
    for (const end = Date.now() + 30000; Date.now() < end && !(said?.state === 'running' && said.pct > 0); await sleep(100)) said = await run('said');
    if (said?.state !== 'running') await quit(1, `BAD the app didn't get going: ${JSON.stringify(said)}`);
    console.log(`ok  upscaling, ${said.pct}% when Chrome closed`);
    await Promise.race([send('Browser.close').catch(() => {}), sleep(5000)]);
    for (const end = Date.now() + 90000; Date.now() < end && !existsSync(result); await sleep(500));
    const good = existsSync(result);
    console.log(good ? `ok  finished without Chrome (${statSync(result).size} bytes)` : 'BAD never finished');
    process.exit(good ? 0 : 1);
  }

  const reply = await fetch(`https://www.sakugabooru.com/post.json?tags=id:${POST}`).catch((e) => ({ status: e.message }));
  if (!reply.ok) await quit(0, `SKIPPED the download: the site can't be reached from here (${reply.status})`);
  const [post] = await reply.json();
  await run(`chrome.runtime.sendMessage(${JSON.stringify({ type: 'download', post: post.id, url: post.file_url, name: 'browser check', scale: 2, keep: true })})`);
  let job;
  for (const end = Date.now() + 110000; Date.now() < end; await sleep(500)) {
    [job] = (await run(`(await chrome.storage.local.get({ downloads: [] })).downloads`)) || [];
    if (['done', 'failed', 'cancelled'].includes(job?.stage)) break;
  }
  const folder = join(downloads, 'Sakugabooru');
  const files = existsSync(folder) ? readdirSync(folder).map((f) => `${f} (${statSync(join(folder, f)).size} bytes)`) : [];
  const good = job?.stage === 'done' && job.upscaled && files.length === 2;
  await quit(good ? 0 : 1, `${good ? 'ok ' : 'BAD'} ${job?.stage} ${job?.error || ''} ${files.join(', ')}`);
} catch (e) {
  await quit(1, `BAD ${e.message}`);
}
