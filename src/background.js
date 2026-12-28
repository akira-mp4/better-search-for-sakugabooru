// Downloads files and hands videos to the upscaler app, if this PC has it.
// The page only reads the "downloads" list this keeps in storage.
if (typeof importScripts === 'function') importScripts('files.js');

const ext = globalThis.browser ?? chrome;
const HOST = 'com.bettersearch.upscaler';
const FOLDER = 'Sakugabooru';
const KEEP = 60;
const ACTIVE = ['downloading', 'queued', 'upscaling'];
const WITH_APP = ['queued', 'upscaling'];

// ---- the list

let jobs = [];
const ready = ext.storage.local.get({ downloads: [] }).then(({ downloads }) => { jobs = downloads; });
function save() {
  showOnToolbar();
  return ext.storage.local.set({ downloads: jobs });
}

// The toolbar button shows how far it is, whatever page or tab is open.
let fresh = false; // something finished since the list was last looked at
function showOnToolbar() {
  const busy = jobs.filter((j) => ACTIVE.includes(j.stage));
  const now = busy.find((j) => j.stage === 'upscaling');
  ext.action.setBadgeText({ text: now ? `${now.pct}%` : busy.length ? '…' : fresh ? '✓' : '' });
  ext.action.setBadgeBackgroundColor({ color: busy.length || !fresh ? '#f0324f' : '#1d7a40' });
  ext.action.setBadgeTextColor({ color: '#ffffff' });
  ext.action.setTitle({ title: now ? `Upscaling ${now.pct}%: ${now.name}` : 'Sakugabooru downloads' });
}

async function tell(job, title, message) {
  if (!(await settings()).notify) return;
  ext.notifications.create(job.id, { type: 'basic', iconUrl: ext.runtime.getURL('icons/128.png'), title, message });
}
ext.notifications.onClicked.addListener(async (id) => {
  ext.notifications.clear(id);
  await ready;
  await actions.show({ id });
});

function update(job, changes) {
  Object.assign(job, changes);
  return save();
}

const settings = () => ext.storage.local.get({ upscale: 2, keepOriginal: false, notify: true });

// ---- the upscaler app

let port = null;
let hello = null; // resolves to the app's version, or null when it isn't installed
let idle = 0;
let drops = 0;

function connect() {
  if (port) return hello;
  hello = new Promise((resolve) => {
    const mine = ext.runtime.connectNative(HOST);
    port = mine;
    const giveUp = setTimeout(() => { resolve(null); mine.disconnect(); if (port === mine) port = null; }, 15000);
    mine.onMessage.addListener((m) => {
      if (m.type === 'hello') {
        clearTimeout(giveUp);
        drops = 0;
        resolve(m.version);
      } else onApp(m);
    });
    mine.onDisconnect.addListener(() => {
      void ext.runtime.lastError; // read it so Chrome doesn't log it: usually just "not installed"
      clearTimeout(giveUp);
      if (port === mine) port = null;
      resolve(null);
      ready.then(reconnect);
    });
  });
  // Remembered so pages can label their buttons without starting the app.
  hello.then((version) => ext.storage.local.set({ app: version || false }));
  restIfIdle();
  return hello;
}

// The app keeps working by itself, so after a drop just ask it again how far it got.
async function reconnect() {
  if (!jobs.some((j) => WITH_APP.includes(j.stage))) return;
  if (++drops > 3) {
    for (const j of jobs) if (WITH_APP.includes(j.stage)) Object.assign(j, { stage: 'failed', error: 'Lost touch with the upscaler app.' });
    drops = 0;
    await save();
    return;
  }
  setTimeout(resume, 1000 * drops);
}

// An open connection keeps this script awake. Let go when there is nothing to wait for.
function restIfIdle() {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (jobs.some((j) => WITH_APP.includes(j.stage))) return restIfIdle();
    port?.disconnect();
    port = null;
  }, 20000);
}

async function onApp(m) {
  await ready;
  const job = jobs.find((j) => j.id === m.id);
  if (!job) return;
  if (m.type === 'gone') return update(job, { missing: true });
  if (m.type !== 'job' || !WITH_APP.includes(job.stage)) return;
  if (m.state === 'queued') return;
  if (m.state === 'running') return update(job, { stage: 'upscaling', pct: m.pct, eta: m.eta });
  if (m.state === 'done') {
    fresh = true;
    await update(job, { stage: 'done', upscaled: true, file: m.file, pct: 100, eta: null });
    if (!job.keep) await removeOriginal(job);
    if (m.speed) {
      const { speed } = await ext.storage.local.get({ speed: {} });
      await ext.storage.local.set({ speed: { ...speed, [job.scale]: m.speed } });
    }
    await tell(job, 'Your upscaled clip is ready', `${job.name}\nClick to see it in its folder.`);
  } else {
    // Failed or cancelled: the original download is still there.
    await update(job, { stage: m.state, error: m.error, eta: null });
    if (m.state === 'failed') await tell(job, 'A clip couldn’t be upscaled', `${job.name}\n${m.error} The original is saved.`);
  }
  restIfIdle();
}

async function removeOriginal(job) {
  try {
    await ext.downloads.removeFile(job.downloadId);
    await ext.downloads.erase({ id: job.downloadId });
  } catch {
    // Already moved or deleted by the user.
  }
}

async function sendToApp(message) {
  if (!(await connect()) || !port) return false;
  port.postMessage(message);
  restIfIdle();
  return true;
}

// ---- downloading

async function start({ post, url, name, scale, keep }) {
  const file = SBP.files.siteFile(url);
  if (!file || !Number.isInteger(post)) return;
  if (jobs.some((j) => j.post === post && ACTIVE.includes(j.stage))) return;
  const wanted = file.video && [2, 3, 4].includes(scale) ? scale : 0;
  const job = {
    id: `${post}-${Date.now().toString(36)}`, post, url: file.url,
    name: SBP.files.safeName(String(name)).slice(0, 140) || String(post),
    scale: wanted, asked: wanted, keep: !!keep, stage: 'downloading', pct: 0, eta: null, error: '',
  };
  jobs = [job, ...jobs.filter((j) => j.post !== post || ACTIVE.includes(j.stage))].slice(0, KEEP);
  await save();
  if (wanted && !(await connect())) Object.assign(job, { scale: 0, noApp: true });
  try {
    job.downloadId = await ext.downloads.download({
      url: file.url, filename: `${FOLDER}/${job.name}.${file.ext}`, conflictAction: 'uniquify',
    });
  } catch {
    return update(job, { stage: 'failed', error: "The browser couldn't start the download." });
  }
  await save();
  const [item] = await ext.downloads.search({ id: job.downloadId });
  if (item) await onDownload(job, item.state, item.error);
}

async function onDownload(job, state, error) {
  if (job.stage !== 'downloading') return;
  if (state === 'interrupted') {
    const stopped = error === 'USER_CANCELED' || error === 'USER_SHUTDOWN';
    return update(job, stopped ? { stage: 'cancelled' } : { stage: 'failed', error: 'The download stopped. Check your connection.' });
  }
  if (state !== 'complete') return;
  const [item] = await ext.downloads.search({ id: job.downloadId });
  if (job.stage !== 'downloading') return; // two events can arrive together
  const file = item.filename.split(/[\\/]/).pop();
  if (!job.scale) return update(job, { stage: 'done', file });
  await update(job, { stage: 'queued', file, path: item.filename });
  if (!(await sendToApp({ type: 'add', id: job.id, path: item.filename, scale: job.scale }))) {
    await update(job, { stage: 'done', noApp: true });
  }
}

ext.downloads.onChanged.addListener(async (change) => {
  if (!change.state) return;
  await ready;
  const job = jobs.find((j) => j.downloadId === change.id);
  if (job) await onDownload(job, change.state.current, change.error?.current);
});

// ---- picking up after a restart

async function resume() {
  await ready;
  for (const job of jobs.filter((j) => j.stage === 'downloading')) {
    const [item] = job.downloadId === undefined ? [] : await ext.downloads.search({ id: job.downloadId });
    if (item) await onDownload(job, item.state, item.error);
    else await update(job, { stage: 'failed', error: 'The download stopped.' });
  }
  // The app may never have got the job, so send it again. It answers with where it is if it already has it.
  for (const job of jobs.filter((j) => WITH_APP.includes(j.stage))) {
    await sendToApp({ type: 'add', id: job.id, path: job.path, scale: job.scale });
  }
}
ext.runtime.onStartup.addListener(resume);
ext.runtime.onInstalled.addListener(resume);

// ---- requests from the page

const actions = {
  download: start,
  async app() {
    return { version: await connect() };
  },
  async show({ id }) {
    const job = jobs.find((j) => j.id === id);
    if (!job) return;
    if (job.upscaled) await sendToApp({ type: 'show', id });
    else if (job.downloadId !== undefined) {
      const [item] = await ext.downloads.search({ id: job.downloadId });
      if (item?.exists) {
        try { await ext.downloads.show(job.downloadId); } catch {}
      } else await update(job, { missing: true });
    }
  },
  async cancel({ id }) {
    const job = jobs.find((j) => j.id === id);
    if (job?.stage === 'downloading' && job.downloadId !== undefined) await ext.downloads.cancel(job.downloadId);
    else if (job && WITH_APP.includes(job.stage)) await sendToApp({ type: 'cancel', id });
  },
  async seen() {
    fresh = false;
    showOnToolbar();
  },
  async clear() {
    jobs = jobs.filter((j) => ACTIVE.includes(j.stage));
    await save();
  },
};

ext.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== ext.runtime.id || !Object.hasOwn(actions, message.type)) return;
  ready.then(() => actions[message.type](message)).then((r) => reply(r ?? {}), (e) => reply({ error: String(e) }));
  return true;
});
