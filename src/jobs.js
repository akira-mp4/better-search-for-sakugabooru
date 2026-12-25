// How a download is described, wherever it shows up: cards, the tray, the panel and the toolbar button.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const { h } = SBP;

  const ACTIVE = ['downloading', 'queued', 'upscaling'];
  const active = (job) => ACTIVE.includes(job.stage);

  function left(seconds) {
    if (seconds === null || seconds === undefined) return '';
    if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec left`;
    return `${Math.round(seconds / 60)} min left`;
  }

  // "Upscaling 43%", plus the time left when it is known.
  function text(job, jobs = []) {
    if (job.missing) return 'The file was moved or deleted.';
    switch (job.stage) {
      case 'downloading': return 'Downloading';
      case 'queued': {
        const ahead = jobs.filter((j) => j !== job && (j.stage === 'upscaling' || (j.stage === 'queued' && jobs.indexOf(j) > jobs.indexOf(job)))).length;
        return ahead > 1 ? `Waiting, ${ahead} ahead of it` : ahead ? 'Next in line' : 'Starting the upscaler';
      }
      case 'upscaling': return [job.pct >= 100 ? 'Finishing up' : `Upscaling ${job.pct}%`, job.pct < 100 && left(job.eta)].filter(Boolean).join(', ');
      case 'done': return job.upscaled ? `Ready, upscaled ${job.scale}×` : 'Saved the original';
      case 'cancelled': return job.path ? 'Stopped. The original is saved.' : 'Stopped';
      default: return job.error;
    }
  }

  // One line of a list. ask(message) talks to the background script.
  function row(job, jobs, ask, { again = false } = {}) {
    const act = (label, type, message = { type, id: job.id }) =>
      h('button', { type: 'button', 'data-key': `${type}-${job.id}`, onclick: () => ask(message) }, label);
    const busy = active(job);
    return h('li', { 'data-stage': job.stage },
      h('div', { class: 'job-name', title: job.name }, job.name),
      h('div', { class: 'job-line' },
        h('span', { class: job.stage === 'failed' ? 'warn' : job.stage === 'done' && !job.missing ? 'good' : 'quiet' }, text(job, jobs)),
        h('span', { class: 'job-acts' },
          busy && act('Stop', 'cancel'),
          again && !busy && act('Download again', 'again', { type: 'download', post: job.post, url: job.url, name: job.name, scale: job.asked ?? job.scale, keep: job.keep }),
          job.stage === 'done' && !job.missing && act('Show', 'show'))),
      busy && h('progress', { max: 100, value: job.stage === 'upscaling' ? job.pct : null, 'aria-label': text(job, jobs) }));
  }

  SBP.jobs = { active, text, row };
})();
