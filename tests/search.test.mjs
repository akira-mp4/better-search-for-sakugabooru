// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
await import('../src/query.js');
await import('../src/tags.js');
const { query: Q, tags } = globalThis.SBP;

const row = (name, type, count, ...aliases) => ({ name, type, count, aliases });
const index = new tags.TagIndex([
  row('animated', 'general', 225811), row('effects', 'general', 133312, 'effect'), row('fighting', 'general', 57452),
  row('smoke', 'general', 64099), row('character_acting', 'general', 90764), row('hair', 'general', 25220), row('cgi', 'general', 9000),
  row('artist_unknown', 'artist', 120170), row('yutaka_nakamura', 'artist', 489), row('takashi_nakamura', 'artist', 168),
  row('yuuki_hayashi', 'artist', 90), row('ryo-timo', 'artist', 150, 'ryosuke_sawa'), row('yoh_yoshinari', 'artist', 598, 'you_yoshinari'),
  row('one_piece', 'copyright', 3952), row('my_hero_academia_series', 'copyright', 2718), row('my_hero_academia', 'copyright', 1987),
  row('shingeki_no_kyojin', 'copyright', 800), row('tengen_toppa_gurren_lagann', 'copyright', 400, 'gurren_lagann'),
  row('re:zero', 'copyright', 200), row('dead_tag', 'general', 0),
]);
const top = (text) => index.suggest(text)[0]?.tag.name;
const read = (text) => index.interpret(text).map((i) => i.raw ?? { all: '', none: '-', any: '~' }[i.mode] + i.name).join(' ');

test('a search survives being read and written again', () => {
  for (const s of [
    '', 'yutaka_nakamura', 'a ~b ~c -d', 'smoke date:>=2026-01-01 ext:mp4,webm score:>=100 rating:s order:score',
    'date:2026-01-01..2026-02-01', 'date:<=2020-01-01', '-rating:e', 'source:*OP*2* user:bob', 'pool:12 order:id', 'height:>=720 order:random',
  ]) assert.equal(Q.stringify(Q.parse(s)), s);
});

test('other ways to write a filter reach the same control', () => {
  assert.equal(Q.parse('score:100..').score, 100);
  assert.equal(Q.parse('score:>99').score, 100);
  assert.equal(Q.parse('rating:safe').rating, 's');
  assert.equal(Q.parse('-rating:explicit').rating, '-e');
  assert.equal(Q.parse('date:2026-01-01..').from, '2026-01-01');
  assert.equal(Q.parse('order:id_desc').sort, '');
});

test('filters with no control are kept, and tags with colons stay tags', () => {
  assert.deepEqual(Q.parse('score:10..20 width:>=100').extra, ['score:10..20', 'width:>=100']);
  assert.deepEqual(Q.parse('re:zero').all, ['re:zero']);
});

test('a tag is only ever in one place', () => {
  const q = Q.addTag(Q.parse('smoke'), 'smoke', 'none');
  assert.deepEqual([q.all, q.none], [[], ['smoke']]);
});

test('up to six tags go straight to the site', () => {
  const p = Q.plan(Q.parse('a b c d e -f ~g ~h order:score'));
  assert.equal(p.test, null);
  assert.equal(p.rest, '');
});

test('past six tags, the most useful go to the site and the rest are checked here', () => {
  const counts = { a: 1, b: 2, c: 3, d: 4, e: 500, x: 900, y: 5 };
  const p = Q.plan(Q.parse('e a b c d -x -y order:score'), (t) => counts[t]);
  assert.equal(p.server, 'a b c d e -x order:score');
  assert.equal(p.rest, '-y');
  assert.equal(p.test(new Set(['a'])), true);
  assert.equal(p.test(new Set(['a', 'y'])), false);
  const many = Q.plan(Q.parse('a b c d e y x'), (t) => counts[t]);
  assert.equal(many.server.split(' ').length, 6);
  assert.equal(many.rest, 'x');
  assert.equal(many.test(new Set(['x'])), true);
  assert.equal(many.test(new Set(['y'])), false);
});

test('suggestions cope with how people really type', () => {
  assert.equal(top('nakamura yutaka'), 'yutaka_nakamura');
  assert.equal(top('nakamu'), 'yutaka_nakamura');
  assert.equal(top('yuki hayashi'), 'yuuki_hayashi');
  assert.equal(top('yo yoshinari'), 'yoh_yoshinari');
  assert.equal(top('gurren'), 'tengen_toppa_gurren_lagann');
  assert.equal(top('ryosuke'), 'ryo-timo');
  assert.equal(top('hero aca'), 'my_hero_academia_series');
  assert.equal(top('yutaka nakumura'), 'yutaka_nakamura');
  assert.equal(top('figthing'), 'fighting');
  assert.equal(top('dead tag'), undefined);
  assert.equal(top('qqqqqq'), undefined);
});

test('a whole sentence becomes tags', () => {
  assert.equal(read('fighting by nakamura yutaka not cgi'), 'fighting yutaka_nakamura -cgi');
  assert.equal(read('one piece smoke'), 'one_piece smoke');
  assert.equal(read('shingeki no kyojin effects'), 'shingeki_no_kyojin effects');
  assert.equal(read('my hero academia -character acting ~smoke ~hair'), 'my_hero_academia -character_acting ~smoke ~hair');
  assert.equal(read('yutaka_nakamura order:score -cgi'), 'yutaka_nakamura order:score -cgi');
  assert.equal(read('re:zero yutaka*'), 're:zero yutaka*');
  assert.equal(read('smoke zzzzzz'), 'smoke zzzzzz');
  assert.equal(index.interpret('smoke zzzzzz')[1].known, false);
  assert.equal(read('-'), '');
});

await import('../src/files.js');
const { files } = globalThis.SBP;

test('downloaded files get readable, safe names', () => {
  const types = { yutaka_nakamura: 'artist', artist_unknown: 'artist', cowboy_bebop: 'copyright', cowboy_bebop_series: 'copyright', 're:zero': 'copyright' };
  const name = (tags, source = '', id = 7) => files.fileName({ id, source, tagSet: new Set(tags.split(' ')) }, (t) => types[t] || 'general');
  assert.equal(name('cowboy_bebop_series cowboy_bebop yutaka_nakamura smoke', '#26'), 'yutaka nakamura - cowboy bebop #26 - 7');
  assert.equal(name('artist_unknown re:zero', 'https://x.com/a'), 're zero - 7');
  assert.equal(name('smoke'), '7');
  assert.equal(name('cowboy_bebop', '..\\..\\evil: <OP>?*'), 'cowboy bebop .. .. evil OP - 7');
  assert.ok(name('cowboy_bebop', 'x'.repeat(500)).length < 80);
  assert.equal(files.safeName('..hidden\u202Egpj. '), 'hiddengpj');
});

test('only files from the site can be downloaded', () => {
  assert.deepEqual(files.siteFile('https://www.sakugabooru.com/data/ab.MP4'), { url: 'https://www.sakugabooru.com/data/ab.MP4', ext: 'mp4', video: true });
  assert.equal(files.siteFile('https://www.sakugabooru.com/data/ab.png').video, false);
  for (const bad of ['http://www.sakugabooru.com/data/a.mp4', 'https://evil.com/data/a.mp4', 'https://sakugabooru.com.evil.com/data/a.mp4', 'https://www.sakugabooru.com/data/a.exe', 'https://www.sakugabooru.com/x/a.mp4', 'nope', undefined]) {
    assert.equal(files.siteFile(bad), null);
  }
});

test('manifest and background script support both Chrome and Firefox', async () => {
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.background.service_worker, 'src/background.js');
  assert.deepEqual(manifest.background.scripts, ['src/files.js', 'src/background.js']);
  assert.ok(manifest.browser_specific_settings?.gecko?.id);

  // Simulate a Firefox event page: browser namespace present, no chrome or importScripts.
  const noop = () => {};
  const listeners = {};
  globalThis.browser = {
    storage: { local: { get: async () => ({ downloads: [] }), set: async () => {} } },
    action: { setBadgeText: noop, setBadgeBackgroundColor: noop, setBadgeTextColor: noop, setTitle: noop },
    notifications: { create: noop, clear: noop, onClicked: { addListener: noop } },
    downloads: { onChanged: { addListener: noop } },
    runtime: {
      id: manifest.browser_specific_settings.gecko.id,
      getURL: (p) => `moz-extension://test/${p}`,
      onStartup: { addListener: noop },
      onInstalled: { addListener: noop },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
    },
  };
  try {
    await import('../src/background.js');
    assert.equal(typeof listeners.message, 'function');
  } finally {
    delete globalThis.browser;
  }
});
