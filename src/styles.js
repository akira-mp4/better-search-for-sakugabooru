// Styles for everything we draw. They live in a shadow root, so the site's CSS and ours never mix.
(() => {
  const SBP = (globalThis.SBP ??= {});
  SBP.css = `
:host { all: initial; display: block; color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }

.root {
  --bg: #222; --sunk: #161616; --raised: #303030; --line: #555; --text: #f2f2f2; --dim: #b0b0b0;
  --red: #f0324f; --link: #f09a99;
  position: relative; color: var(--text); font: 12px/1.5 verdana, sans-serif;
}
button, input, select { font: inherit; color: inherit; margin: 0; }
button { cursor: pointer; background: var(--raised); border: 1px solid var(--line); border-radius: 3px; padding: 5px 10px; }
button:hover { border-color: #999; }
button:disabled { opacity: .4; cursor: default; }
button.text { background: none; border: 0; padding: 5px 0; color: var(--link); }
button.text:hover { text-decoration: underline; }
input[type=text], input[type=date], select {
  height: 30px; padding: 0 8px; background: var(--sunk); border: 1px solid var(--line); border-radius: 3px;
}
input::placeholder { color: #8f8f8f; }
a { color: var(--link); }
:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
h3 { margin: 0 0 4px; font-size: 12px; }
ul { list-style: none; margin: 0; padding: 0; }
p { margin: 0; }

.t-artist { color: #dcdc28; }
.t-copyright { color: #f56af5; }
.t-terminology { color: #3fd03f; }
.t-general { color: var(--link); }
.t-meta { color: #ff7b7b; }
.t-circle { color: #22cccc; }
.t-faults { color: #ff6060; }

/* search field */
.top { position: sticky; top: 0; z-index: 5; background: var(--bg); padding: 8px 0; }
@media (max-height: 640px), (max-width: 700px) { .top { position: static; } }
.search { position: relative; display: flex; gap: 8px; margin: 0; }
.field {
  flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 5px;
  min-height: 40px; padding: 5px 8px; background: var(--sunk); border: 1px solid #777; border-radius: 4px; cursor: text;
}
.field:focus-within { border-color: #fff; }
.field input { flex: 1; min-width: 150px; height: 28px; padding: 0 2px; background: none; border: 0; outline: 0; font-size: 13px; }
.go { background: var(--red); border-color: var(--red); color: #fff; font-weight: bold; padding: 0 18px; }
.go:hover { background: #d5203d; border-color: #d5203d; }
.chips { display: contents; }
.chip { display: inline-flex; align-items: stretch; max-width: 100%; background: var(--raised); border-radius: 3px; }
.chip-name { min-width: 0; padding: 4px 2px 4px 8px; border: 0; background: none; color: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip button.chip-name:hover { text-decoration: underline; }
.chip .x { border: 0; background: none; padding: 0 8px; color: var(--dim); font-size: 14px; line-height: 1; }
.chip .x:hover { color: #fff; }
.chip.none { background: none; box-shadow: inset 0 0 0 1px var(--line); }
.chip.extra { color: var(--dim); }

/* suggestions */
.options {
  position: absolute; z-index: 20; top: calc(100% + 4px); left: 0; right: 0; max-width: 640px; max-height: min(460px, 70vh);
  overflow: auto; padding: 5px 0; background: #191919; border: 1px solid #777; border-radius: 4px; box-shadow: 0 10px 28px rgb(0 0 0 / .55);
}
.option { display: flex; align-items: center; gap: 10px; min-height: 30px; padding: 2px 6px 2px 12px; cursor: pointer; }
.option.active { background: #383838; }
.option .name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.option .kind { color: var(--dim); }
.option .count { min-width: 56px; text-align: right; color: var(--dim); font-variant-numeric: tabular-nums; }
.via { color: var(--dim); }
.words b { margin: 0 6px 0 2px; }
.words .unknown { color: var(--dim); font-weight: normal; text-decoration: underline dotted; }
.head { padding: 8px 12px 3px; color: var(--dim); }
.note { padding: 6px 12px; color: var(--dim); }
.keys { margin-top: 5px; padding: 7px 12px 3px; border-top: 1px solid #333; color: var(--dim); font-size: 11px; }
.out { border: 0; background: none; padding: 0; width: 26px; height: 26px; color: var(--dim); font-size: 15px; line-height: 1; flex: none; }
.out:hover { background: #4a4a4a; color: #fff; }

/* the box on other pages */
.small .search { flex-direction: column; gap: 5px; }
.small .field { min-height: 32px; padding: 3px 5px; }
.small .field input { min-width: 90px; font-size: 12px; }
.small .go { height: 28px; }
.small .options { right: auto; width: min(420px, 90vw); top: calc(100% - 28px); text-align: left; }
.small .popup { text-align: left; }

.front { max-width: 640px; margin: 0 auto; text-align: left; }

/* filters */
.filters { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; align-items: end; }
.filter { display: inline-flex; flex-direction: column; gap: 2px; }
.filter span { color: var(--dim); font-size: 11px; }
.filter input[type=text] { width: 130px; }
.filter.on span { color: #fff; }
.filter.on select, .filter.on input { border-color: var(--red); background: #3a1820; }
.dates { display: inline-flex; gap: 8px; }
.filters button.text { height: 30px; }

/* count, save, view */
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 18px; margin: 6px 0 10px; }
.status { font-weight: bold; font-variant-numeric: tabular-nums; }
.status .text { font-weight: normal; margin-left: 10px; }
.size { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; color: var(--dim); }
.size input { width: 130px; accent-color: var(--red); }
.popup { position: absolute; z-index: 30; background: #191919; border: 1px solid #777; border-radius: 4px; box-shadow: 0 10px 28px rgb(0 0 0 / .55); }
.menu { display: flex; flex-direction: column; padding: 5px 0; }
.menu button { border: 0; border-radius: 0; background: none; text-align: left; padding: 7px 14px; }
.menu button:hover { background: #383838; }
.menu .on { color: #fff; font-weight: bold; }
.view { display: flex; flex-direction: column; align-items: flex-start; gap: 7px; width: 290px; padding: 12px 14px; }
.view h3 { margin: 6px 0 0; }
.view form { display: flex; gap: 6px; width: 100%; }
.view form input { flex: 1; min-width: 0; }
.check { display: flex; gap: 8px; align-items: center; cursor: pointer; }
.check input { accent-color: var(--red); width: 15px; height: 15px; }
.hidden-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.hidden-tags:empty { display: none; }

.downloads { width: 340px; max-height: min(560px, 75vh); overflow: auto; align-items: stretch; }
.downloads > button { align-self: flex-start; }
.box { width: 310px; }
.box .jobs:empty { display: none; }
.box .jobs li, .tray .jobs li:first-child { border-top: 0; }
.choices { display: flex; flex-direction: column; gap: 10px; }
.view form.choices { gap: 10px; }
.choices fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.choices legend { padding: 0; margin-bottom: 6px; font-weight: bold; }
.choice { display: flex; align-items: center; gap: 9px; min-height: 40px; padding: 4px 10px; border: 1px solid var(--line); border-radius: 3px; cursor: pointer; }
.choice:hover { border-color: #999; }
.choice:has(:checked) { border-color: var(--red); background: #3a1d23; }
.choice:has(:disabled) { opacity: .45; cursor: default; }
.view form .choice input { flex: none; margin: 0; accent-color: var(--red); }
.choice-name { flex: 1; }
.choice .quiet { text-align: right; font-size: 11px; line-height: 1.35; font-variant-numeric: tabular-nums; }
.view form .check input { flex: none; }
.go-big { min-height: 36px; background: var(--red); border-color: var(--red); color: #fff; font-weight: bold; }
.go-big:hover { background: #d5203d; }
.good { color: #6fd694; }

/* corner box while something is working */
.tray {
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; width: min(340px, calc(100vw - 32px)); padding: 10px 14px;
  background: #191919; border: 1px solid #777; border-radius: 4px; box-shadow: 0 10px 28px rgb(0 0 0 / .6);
}
.tray-head { display: flex; align-items: center; gap: 14px; }
.tray-head strong { flex: 1; min-width: 0; font-size: 14px; font-variant-numeric: tabular-nums; }
.tray .jobs { margin-top: 6px; max-height: 45vh; overflow: auto; }
.toolbar { width: 340px; max-height: 560px; }

/* toolbar hub popup */
.hub { width: 380px; max-height: 560px; display: flex; flex-direction: column; background: #191919; }
.hub-top { padding: 11px 14px 0; border-bottom: 1px solid #333; flex: none; }
.hub-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 9px; }
.hub-title { display: inline-flex; align-items: center; gap: 7px; font-weight: bold; font-size: 13px; letter-spacing: .01em; }
.hub-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--red); }
.hub-acts { display: flex; align-items: center; gap: 6px; }
.hub-acts button { padding: 3px 8px; font-size: 11px; }
.hub-search { display: flex; gap: 6px; margin-bottom: 9px; }
.hub-search input { flex: 1; min-width: 0; height: 30px; }
.hub-search .go { height: 30px; padding: 0 13px; }
.hub-tabs { display: flex; gap: 2px; margin: 0 -2px; }
.hub-tabs button {
  position: relative; flex: 1; border: 0; border-bottom: 2px solid transparent; border-radius: 0;
  background: none; padding: 6px 8px 8px; color: var(--dim); font-weight: bold; font-size: 11px;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
}
.hub-tabs button:hover { color: var(--text); }
.hub-tabs button.on { color: #fff; border-bottom-color: var(--red); }
.hub-badge { padding: 0 5px; border-radius: 9px; background: var(--red); color: #fff; font-size: 10px; line-height: 15px; font-variant-numeric: tabular-nums; }
.hub-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 11px; }
.hub-pills { display: flex; align-items: center; gap: 5px; }
.hub-pills button { padding: 3px 9px; font-size: 11px; border-radius: 12px; background: #262626; border-color: #3d3d3d; color: var(--dim); }
.hub-pills button:hover { color: #fff; border-color: #666; }
.hub-pills button.on { background: #3a1820; border-color: var(--red); color: #fff; }
.hub-pills .hub-refresh { margin-left: auto; border-radius: 3px; padding: 3px 8px; }
.hub-hero, .hub-card { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.hub-hero .thumb { border-radius: 4px; }
.hub-card .thumb { border-radius: 3px; }
.hub-hero .frame:hover .thumb, .hub-card .frame:hover .thumb { outline: 2px solid var(--red); }
.hub-label { position: absolute; top: 5px; left: 5px; padding: 1px 6px; border-radius: 2px; background: var(--red); color: #fff; font-size: 10px; font-weight: bold; letter-spacing: .03em; }
.hub-score { position: absolute; top: 5px; right: 5px; padding: 1px 6px; border-radius: 2px; background: rgb(0 0 0 / .78); color: #fff; font-size: 11px; font-variant-numeric: tabular-nums; }
.hub-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.hub-meta { display: flex; flex-direction: column; gap: 1px; font-size: 11px; line-height: 1.35; }
.hub-meta .line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hub-section { display: flex; flex-direction: column; gap: 6px; }
.hub-section h3 { margin: 0; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--dim); }
.hub-list { display: flex; flex-direction: column; gap: 4px; }
.hub-item { display: flex; align-items: center; gap: 6px; }
.hub-item .hub-go { flex: 1; min-width: 0; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 5px 8px; background: #242424; border-color: #3a3a3a; }
.hub-item .hub-go:hover { border-color: #777; }
.hub-item .hub-del { padding: 4px 8px; background: none; border-color: transparent; color: var(--dim); }
.hub-item .hub-del:hover { color: #fff; border-color: #555; }
.hub-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.hub-tags button { padding: 3px 8px; font-size: 11px; background: #262626; border-color: #3d3d3d; }
.hub-tags button:hover { border-color: var(--red); color: #fff; }
.hub-state { padding: 24px 8px; text-align: center; color: var(--dim); }
.hub-state button { margin-top: 8px; }
.hub-status { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 3px; background: #222; border: 1px solid #353535; font-size: 11px; }
.hub-foot {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 14px; border-top: 1px solid #333; background: #141414; font-size: 11px;
}
.hub-foot a { text-decoration: none; color: var(--dim); }
.hub-foot a:hover { color: #fff; text-decoration: underline; }
.hub-foot a.hub-kofi {
  padding: 3px 9px; border-radius: 12px; border: 1px solid #5a2630; background: #2b161b;
  color: #ff9aa8; font-weight: bold;
}
.hub-foot a.hub-kofi:hover { border-color: var(--red); background: var(--red); color: #fff; text-decoration: none; }
.stack { display: flex; flex-direction: column; gap: 4px; }
.note-box { padding: 9px 10px; border: 1px solid var(--line); border-radius: 3px; background: #262626; }
.note-box button { margin-top: 8px; }
.quiet { color: var(--dim); }
.warn { color: #ff8a8a; }
.jobs li { padding: 7px 0; border-top: 1px solid #333; }
.job-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.job-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 28px; }
.job-acts { display: flex; gap: 6px; flex: none; }
.job-line button { padding: 2px 9px; }
progress { appearance: none; display: block; width: 100%; height: 10px; margin-top: 5px; border: 0; border-radius: 5px; overflow: hidden; background: #3a3a3a; }
progress::-webkit-progress-bar { background: #3a3a3a; }
progress::-webkit-progress-value { background: var(--red); transition: width .4s; }
progress::-moz-progress-bar { background: var(--red); transition: width .4s; }
progress:indeterminate { background: linear-gradient(90deg, #3a3a3a 25%, var(--red) 50%, #3a3a3a 75%) 0 0 / 200% 100%; animation: wait 1.4s linear infinite; }
progress:indeterminate::-webkit-progress-bar { background: none; }
progress:indeterminate::-moz-progress-bar { background: none; }
@keyframes wait { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) { progress:indeterminate { animation: none; } }

/* narrow down */
.body { display: flex; align-items: flex-start; gap: 20px; }
.facets { flex: none; width: 200px; }
.facets summary { cursor: pointer; font-weight: bold; font-size: 13px; margin-bottom: 8px; }
.facets section { margin-bottom: 14px; }
.facets li, .info li { display: flex; align-items: center; }
.line a { text-decoration: none; }
.tag { border: 0; background: none; padding: 0; text-align: left; }
.facets .tag, .info .tag { flex: 1; min-width: 0; padding: 3px 0; overflow-wrap: anywhere; }
.tag:hover { text-decoration: underline; border-color: transparent; }
.facets .count { padding: 0 4px 0 8px; color: var(--dim); font-variant-numeric: tabular-nums; }

/* posts */
.results { flex: 1; min-width: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(var(--size), 100%), 1fr)); gap: 16px 12px; }
.grid.plain { gap: 6px; }
.grid.plain .details { display: none; }
.grid.stale { opacity: .45; }
.card { min-width: 0; content-visibility: auto; contain-intrinsic-size: auto 200px; }
.card.dimmed { opacity: .4; }
.thumb { position: relative; display: block; aspect-ratio: 16 / 9; background: #111; overflow: hidden; }
.thumb img, .thumb video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.crop .thumb img, .crop .thumb video { object-fit: cover; }
.thumb .live { opacity: 0; }
.thumb.playing .live { opacity: 1; background: #111; }
.frame { position: relative; }
.frame:hover .thumb { outline: 2px solid var(--red); outline-offset: 0; }
.thumb:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.thumb.loading::after { content: ''; position: absolute; left: 0; bottom: 0; height: 3px; width: 35%; background: var(--red); animation: slide 1s linear infinite; }
@keyframes slide { from { left: -35%; } to { left: 100%; } }
@media (prefers-reduced-motion: reduce) { .thumb.loading::after { animation: none; width: 100%; } }
.dl {
  position: absolute; top: 6px; right: 6px; display: grid; place-items: center; min-width: 32px; height: 32px; padding: 0 7px;
  background: rgb(0 0 0 / .82); border: 1px solid rgb(255 255 255 / .55); color: #fff; font-weight: bold; font-variant-numeric: tabular-nums; opacity: 0;
}
.dl svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.frame:hover .dl, .dl:focus-visible, .dl[aria-expanded=true], .dl[data-stage]:not([data-stage=""], [data-stage=cancelled]) { opacity: 1; }
.dl:hover { background: var(--red); border-color: #fff; }
.dl[data-stage=done] { background: #1d7a40; border-color: #6fd694; }
.strip {
  position: absolute; left: 0; right: 0; bottom: 0; padding: 5px 8px; overflow: hidden; pointer-events: none; color: #fff; font-weight: bold;
  font-variant-numeric: tabular-nums; background: linear-gradient(to right, var(--red) var(--done), rgb(0 0 0 / .86) var(--done));
}
.strip span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-shadow: 0 1px 2px rgb(0 0 0 / .7); }
.dl[data-stage=failed] { border-color: #ff8a8a; color: #ff8a8a; }
.dl[data-stage=failed]:hover { color: #fff; }
@media (hover: none) { .dl { opacity: 1; } }
.badge { position: absolute; top: 5px; left: 5px; padding: 1px 6px; background: rgb(0 0 0 / .78); color: #fff; font-size: 11px; border-radius: 2px; }
.details { padding-top: 5px; line-height: 1.45; }
.line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.line .none, .facts { color: var(--dim); }
.facts { font-size: 11px; }
.facts span + span::before { content: '\\00a0\\00b7\\00a0'; }
.foot { min-height: 60px; padding: 24px 0; text-align: center; color: var(--dim); }
.foot p + p, .foot p + button { margin-top: 10px; }
.foot .text { margin: 0 6px; }
.drops button { margin: 3px; }

@media (max-width: 899px) {
  .body { flex-direction: column; gap: 10px; }
  .facets { width: 100%; }
  .field input { min-width: 90px; }
  .facets ul { display: flex; flex-wrap: wrap; gap: 0 18px; }
  .facets .tag { flex: none; }
  .facets summary { margin-bottom: 4px; }
  .results { width: 100%; }
}

/* quick view */
.viewer { width: min(1500px, 96vw); height: min(940px, 94vh); max-width: none; max-height: none; padding: 0; border: 1px solid #555; border-radius: 4px; background: #181818; color: var(--text); overflow: hidden; }
.viewer[open] { display: flex; }
.viewer::backdrop { background: rgb(0 0 0 / .8); }
.viewer-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.stage { flex: 1; min-height: 0; display: flex; background: #000; }
.stage img, .stage video { width: 100%; height: 100%; object-fit: contain; outline: 0; }
.controls { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; }
.controls .end { margin-left: auto; }
.dl-words { min-width: 130px; background: var(--red); border-color: var(--red); color: #fff; font-weight: bold; }
.dl-words:hover { background: #d5203d; }
.dl-words[data-stage=upscaling] { background: linear-gradient(to right, var(--red) var(--done), #4a1a24 var(--done)); font-variant-numeric: tabular-nums; }
.dl-words[data-stage=done] { background: #1d7a40; border-color: #6fd694; }
.speeds { display: inline-flex; margin: 0 6px; }
.speeds button { border-radius: 0; margin-left: -1px; padding: 5px 8px; }
.speeds .on { background: #f2f2f2; color: #111; }
.info { width: 250px; flex: none; overflow: auto; padding: 12px 14px; }
.info section { margin-top: 12px; }
.links { display: flex; gap: 14px; }
dl { margin: 14px 0 0; }
dl div { display: flex; gap: 8px; padding: 2px 0; }
dt { width: 66px; flex: none; color: var(--dim); }
dd { margin: 0; overflow-wrap: anywhere; min-width: 0; }
@media (max-width: 760px) {
  .viewer[open] { flex-direction: column; }
  .viewer-main { flex: 2; min-height: 0; }
  .info { width: auto; flex: 1; }
}
`;
})();
