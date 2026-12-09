/* Palette board: one tile per palette of blend (original first), each the
 * conversation screen in light and dark, cropped to its key area (code block
 * → composer), with a short strip above showing the owner's own bubble (a
 * second embed of the same screen, scrolled to it). Colours in the captions are read from the embedded screen's
 * resolved tokens, so the board can never disagree with palette.css. */
const BASE = 'blend';
const IDS = globalThis.TALKTALK_DIRECTIONS.filter((d) => d === BASE || d.startsWith(`${BASE}-`));
const SCHEMES = ['light', 'dark'];

/** One line of character per palette (mirrors each palette's DESIGN.md). */
const CHARACTER = {
  blend: 'Original: lilac-tinted canvas and owner bubble, lagoon cyan action.',
  'blend-graphite-coral': 'Neutral graphite glass, one warm coral action; the owner speaks in solid graphite.',
  'blend-ink-indigo': 'Cool near-neutral paper, one deep electric indigo action; the owner in quiet steel.',
  'blend-stone-emerald': 'Warm stone paper, rich emerald action (lit jade at night); the owner in sand.',
  'blend-navy-amber': 'Cream by day, deep navy by night, honey amber action; the owner speaks in navy.',
  'blend-mono-red': 'Almost colourless greys and one signal red action; the owner in plain grey.',
  'blend-slate-lime': "Cool slate glass with precise's volt lime as the action; the owner in slate blue.",
};

/** Swatches shown under each shot: [token, meaning]. */
const SWATCHES = [
  ['--accent', 'action fill'],
  ['--accent-text', 'tinted text · focus · syntax function'],
  ['--bubble-bg', 'owner bubble'],
  ['--risk-2', 'external tier'],
  ['--risk-3', 'irreversible / credential tier'],
  ['--success-text', 'success'],
];

const grid = document.getElementById('grid');
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 1;
const ctx = canvas.getContext('2d', { willReadFrequently: true });
/** Any computed colour → #rrggbb (flattened over the shot's own canvas colour). */
const hex = (css, under) => {
  ctx.clearRect(0, 0, 1, 1);
  for (const c of [under, css]) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); }
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
};
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const src = (id, scheme) => `../conversation/?direction=${id}&state=streaming&theme=${scheme}&motion=reduced`;

function tileHtml(id) {
  const name = id === BASE ? 'blend' : id.slice(BASE.length + 1);
  const tag = id === BASE ? 'original' : `${BASE}-${name}`;
  const shots = SCHEMES.map((scheme) => `
      <figure class="shot" data-scheme="${scheme}">
        <div class="shot__crop shot__crop--owner" data-crop="owner">
          <iframe title="${esc(`${name}, ${scheme}: the owner's message`)}" tabindex="-1" loading="eager" src="${src(id, scheme)}"></iframe>
        </div>
        <div class="shot__crop" data-crop="key">
          <iframe title="${esc(`${name}, ${scheme}: reply, approval, composer`)}" tabindex="-1" loading="eager" src="${src(id, scheme)}"></iframe>
        </div>
        <figcaption class="shot__cap">
          <span class="shot__scheme">${scheme}</span>
          <span>action <span class="shot__hex" data-hex="--accent">…</span></span>
          <span>owner <span class="shot__hex" data-hex="--bubble-bg">…</span></span>
          <span class="swatches">${SWATCHES.map(([t, label]) => `<i class="swatch" data-swatch="${t}" title="${esc(label)}"></i>`).join('')}</span>
        </figcaption>
      </figure>`).join('');
  return `<article class="tile" data-id="${id}">
    <header class="tile__head">
      <h2 class="tile__name">${esc(name)} <span class="tile__tag">${esc(tag)}</span></h2>
      <p class="tile__line">${esc(CHARACTER[id] ?? '')}</p>
    </header>
    <div class="tile__pair">${shots}</div>
  </article>`;
}

/** Resolves when the embedded screen has rendered (html[data-ready]). */
function ready(frame) {
  return new Promise((resolve) => {
    const check = () => {
      const doc = frame.contentDocument;
      if (doc?.documentElement?.dataset.ready === 'true') return resolve(doc);
      requestAnimationFrame(check);
    };
    if (frame.contentDocument?.readyState === 'complete') check();
    frame.addEventListener('load', check, { once: true });
  });
}

const setCrop = (crop, x, y, w, h) => {
  crop.style.setProperty('--crop-x', `${x}px`);
  crop.style.setProperty('--crop-y', `${y}px`);
  crop.style.setProperty('--crop-w', `${w}px`);
  crop.style.setProperty('--crop-h', `${h}px`);
};

async function fill(figure) {
  const keyCrop = figure.querySelector('[data-crop="key"]');
  const ownerCrop = figure.querySelector('[data-crop="owner"]');
  const frame = keyCrop.querySelector('iframe');
  const [doc, ownerDoc] = await Promise.all([ready(frame), ready(ownerCrop.querySelector('iframe'))]);
  const win = frame.contentWindow;
  // Key area: from the reply's code block to the composer, with a little air.
  const a = doc.querySelector('#thread .codeblock').getBoundingClientRect();
  const b = doc.querySelector('#dock').getBoundingClientRect();
  const pad = 14;
  const x = Math.min(a.left, b.left) - pad;
  const w = Math.max(a.right, b.right) + pad - x;
  setCrop(keyCrop, x, a.top - pad, w, b.bottom + pad - (a.top - pad));
  // Owner strip: the same screen scrolled to the owner's own bubble, same columns.
  // Scroll only the thread's own scroller (scrollIntoView would also move the page).
  const row = ownerDoc.querySelector('#thread .message--user');
  const scroller = ownerDoc.getElementById('scroller');
  scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 3 * pad;
  const r = row.getBoundingClientRect();
  setCrop(ownerCrop, x, r.top - pad, w, r.height + 2 * pad);
  // Colours, resolved by the screen itself.
  const probe = doc.createElement('div');
  doc.body.append(probe);
  const resolve = (token) => { probe.style.color = `var(${token})`; return win.getComputedStyle(probe).color; };
  const under = resolve('--bg');
  for (const el of figure.querySelectorAll('[data-hex]')) el.textContent = hex(resolve(el.dataset.hex), under);
  for (const el of figure.querySelectorAll('[data-swatch]')) {
    const c = hex(resolve(el.dataset.swatch), under);
    el.style.background = c;
    el.title = `${el.title} ${c}`;
  }
  probe.remove();
}

grid.innerHTML = IDS.map(tileHtml).join('');
await document.fonts.ready;
await Promise.all([...grid.querySelectorAll('.shot')].map(fill));
document.documentElement.dataset.ready = 'true';
