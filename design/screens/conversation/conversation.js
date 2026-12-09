/* Conversation prototype: a private chat with one Bot. Every state is
 * reachable via ?state=<name>; the direction via ?direction=<id>.
 *
 * Motion: CSS/WAAPI on transform, opacity and clip-path only (ADR 0001 M1/M2):
 * message enter, FLIP for siblings, clip reveal for trace/detail/card
 * expansion, CSS loops for the streaming caret, spinners and typing dots.
 * Icon state changes (trace status spinner → check/x, chevrons, send → stop)
 * are persistent morphicons slots — the M1 exception, spring from
 * --morph-stiffness/--morph-damping (iconSpring), settles ≤ 400 ms, follows the
 * OS reduced-motion setting. No literal durations or easings here: everything
 * is read from tokens (getComputedStyle). */
import { createMorph } from '../../vendor/morphicons/dom.js';
import { icons } from '../../vendor/icons.js';
import { REQUESTS, esc, icon, morphIcon, card, receipt } from '../approval-card/approval-card.view.js';

// ─── Demo timing (simulated system latency, not motion) ────────────────
const SIMULATED_ACK_DELAY = 900; // agent acknowledges an approval

const STATES = ['streaming', 'idle', 'trace-expanded', 'empty'];
const DIRECTIONS = globalThis.TALKTALK_DIRECTIONS; // screens/directions.js

// ─── Content (realistic, about talktalk itself): content.json ─────────
let C = null; // loaded at boot
const stepList = (live) => C.steps.map((s) => (live && s.live ? { ...s, ...s.live } : s));

// ─── Model ─────────────────────────────────────────────────────────────
function modelFor(state) {
  const live = state === 'streaming' || state === 'trace-expanded';
  return {
    state,
    empty: state === 'empty',
    live,
    traceOpen: state === 'trace-expanded',
    openLines: new Set(state === 'trace-expanded' ? ['t-test'] : []),
    approval: { id: 'ap-push', req: REQUESTS.push, status: 'pending', decision: null, note: '', expanded: false, slow: false },
    draft: state === 'idle' ? C.draft : '',
    attachment: state !== 'empty',
  };
}

const params = new URLSearchParams(location.search);
let stateName = STATES.includes(params.get('state')) ? params.get('state') : 'streaming';
let model = null; // built at boot, after content.json
let ackTimer = 0;

// ─── DOM helpers ───────────────────────────────────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const root = document.documentElement;
const thread = $('#thread');
const dock = $('#dock');
const scroller = $('#scroller');
const ghosts = $('#ghosts');
const latest = $('#scroll-latest');
const live = $('#live');
const announce = (text) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = text; }); };

// ─── Templates: shadcn AI Elements / coss chat / assistant-ui structure ─
// Divider (coss chat): date or unread marker.
const divider = (key, label, unread = false) =>
  `<li class="divider${unread ? ' divider--unread' : ''}" data-key="${key}" role="separator" aria-label="${esc(label)}"><span class="meta">${esc(label)}</span></li>`;

// Message from="user" → Bubble.
const ownerMessage = () => `<li class="message message--user">
    <div class="msg msg--user bubble" data-key="m-owner"><p>${esc(C.owner.text)}</p></div>
    <time class="meta message__time" datetime="2026-12-09T${C.owner.time}" data-key="m-owner-time">${C.owner.time}</time>
  </li>`;

// Trace status: a persistent morph slot (loader-circle → check / x).
const STATUS_ICON = { running: 'loader-circle', done: 'check', fixed: 'check', failed: 'x' };
const statusIcon = (key, status) =>
  morphIcon(key, STATUS_ICON[status], `icon icon--sm trace__status-icon${status === 'running' ? ' is-spinning' : ''}`);

function statusText(s) {
  if (s.status === 'running') return '<span class="meta">running</span>';
  if (s.status === 'fixed') return '<span class="meta"><span class="t-fail">failed</span> → <span class="t-pass">fixed</span></span>';
  if (s.status === 'failed') return '<span class="meta t-fail">failed</span>';
  return `<span class="meta">${esc(s.time)}</span>`;
}

function stepDetail(s) {
  const d = s.detail;
  switch (d.kind) {
    case 'paths': return `<ul class="trace__paths meta">${d.items.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
    case 'sources': return `<ul class="sources">${d.items.map((h, i) => `<li><span class="sources__n meta">${i + 1}</span><span class="meta">${esc(h)}</span></li>`).join('')}</ul>`;
    case 'output': return `<pre class="code code--block trace__output"><code>${d.lines.map(([k, l]) => `<span class="out out--${k}">${esc(l)}</span>`).join('\n')}</code></pre>`;
    case 'diff': return `<ol class="code diff" aria-label="Diff">${d.lines.map(([op, l]) => `<li data-op="${op}"><span class="sr-only">${op === '+' ? 'added' : 'removed'}</span>${esc(op)} ${esc(l)}</li>`).join('')}</ol>`;
    default: return `<p class="trace__text${d.mono ? ' meta' : ''}">${esc(d.text)}</p>`;
  }
}

// Trace → Trace Line (icon · title · description · status) → Collapsible detail.
function traceLine(s) {
  const open = model.openLines.has(s.id);
  return `<li class="trace__line" data-status="${s.status}">
      <button class="trace__head" type="button" data-act="line" data-id="${s.id}" aria-expanded="${open}" aria-controls="${s.id}-detail">
        ${icon(s.icon, 'icon icon--sm trace__icon')}
        <span class="trace__title">${esc(s.title)}</span>
        ${s.note ? `<span class="trace__desc meta">${esc(s.note)}</span>` : ''}
        <span class="trace__status" data-status="${s.status}">${statusIcon(`${s.id}:status`, s.status)}${statusText(s)}</span>
        ${morphIcon(`${s.id}:chevron`, open ? 'chevron-down' : 'chevron-right', 'icon icon--sm trace__chevron')}
      </button>
      ${open ? `<div class="trace__detail" id="${s.id}-detail">${stepDetail(s)}</div>` : ''}
    </li>`;
}

function trace() {
  const list = stepList(model.live);
  const summary = C.trace[model.live ? 'live' : 'done'].summary;
  const count = model.live ? `step ${list.length} of ${list.length}` : `${list.length} steps`;
  return `<div class="trace" data-key="trace" data-sig="${model.traceOpen}|${[...model.openLines].join()}|${model.live}">
      <button class="trace__summary" type="button" data-act="trace" aria-expanded="${model.traceOpen}" aria-controls="trace-group">
        ${statusIcon('trace:status', model.live ? 'running' : 'done')}
        <span class="trace__summary-text">${summary}</span>
        <span class="meta">· ${count}</span>
        ${morphIcon('trace:chevron', model.traceOpen ? 'chevron-up' : 'chevron-down', 'icon icon--sm trace__chevron')}
      </button>
      ${model.traceOpen ? `<ol class="trace__group" id="trace-group" aria-label="Steps">${list.map(traceLine).join('')}</ol>` : ''}
    </div>`;
}

// Markdown (rendered; M3: parsed and highlighted off the main thread in the app).
const CODE = [
  '<span class="tok-c">// expiry is checked before anything is stored</span>',
  '<span class="tok-k">export async function</span> <span class="tok-f">decide</span>(req: <span class="tok-t">Approval</span>, d: <span class="tok-t">Decision</span>) {',
  '  <span class="tok-k">if</span> (req.expiresAt &lt; Date.<span class="tok-f">now</span>()) <span class="tok-k">return</span> <span class="tok-f">expire</span>(req);',
  '  <span class="tok-k">await</span> store.<span class="tok-f">put</span>(req.id, { ...d, at: Date.<span class="tok-f">now</span>() });',
  '  <span class="tok-k">return</span> lanes.<span class="tok-f">get</span>(req.lane).<span class="tok-f">deliver</span>(d);',
  '}',
].join('\n');

// Message parts interleave like AI SDK UI parts: text → tool (approval) → text.
function markdown() {
  return `<div class="md" data-key="md">
      <h3>approval-relay is ready to ship</h3>
      <p>All 6 tasks in <code>add-approval-relay</code> are verified against their checks.</p>
      <ul>
        <li>Decisions are stored <strong>before</strong> delivery, so a crash never loses an answer.</li>
        <li>Expired requests flatten in place; <code>bun test</code> caught one leak, now fixed.</li>
        <li>Lane routing is documented in <code>docs/relay.md</code>.</li>
      </ul>
      <figure class="codeblock">
        <figcaption class="codeblock__head"><span class="meta">ts</span><span class="meta codeblock__file">decision.ts</span>
          <button class="btn btn--plain btn--icon codeblock__copy" type="button" aria-label="Copy code" title="Copy code">${icon('copy', 'icon icon--sm')}</button></figcaption>
        <pre class="code code--block"><code>${CODE}</code></pre>
      </figure>
      <table>
        <thead><tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col" class="num">Time</th></tr></thead>
        <tbody>
          ${C.checks.map(([c, r, t]) => `<tr><td><code>${esc(c)}</code></td><td>${esc(r)}</td><td class="num meta">${esc(t)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// The text part after the approval keeps streaming while the request waits (non-blocking relay, U2).
function markdownTail() {
  const tail = model.live
    ? 'Codex is waiting on the push above. Once you allow it I’ll open the review request and ask Reviewer for a second<span class="caret" aria-hidden="true"></span>'
    : 'Codex is waiting on the push above. Once you allow it I’ll open the review request and ask Reviewer for a second opinion.';
  return `<div class="md" data-key="md-tail" data-sig="${model.live}"><p>${tail}</p></div>`;
}

// Message actions (idle): copy · retry · follow-up.
const messageActions = () => `<div class="message__actions" data-key="actions" role="toolbar" aria-label="Message actions">
    <button class="btn btn--plain btn--icon" type="button" aria-label="Copy" title="Copy">${icon('copy', 'icon')}</button>
    <button class="btn btn--plain btn--icon" type="button" aria-label="Retry" title="Retry">${icon('rotate-ccw', 'icon')}</button>
    <button class="btn btn--plain" type="button">${icon('reply', 'icon')}Follow up</button>
    <span class="meta message__stamp">${C.bot.finishedAt}</span>
  </div>`;

// Message from="assistant": header · Trace · Markdown · approval card (assistant-ui-like tool approval) · Markdown.
function botMessage() {
  const ap = model.approval;
  const resolved = ap.status === 'approved' || ap.status === 'denied';
  return `<li class="message message--bot" aria-busy="${model.live}">
      <header class="message__head" data-key="m-bot-head">
        <span class="avatar avatar--bot" aria-hidden="true">Ar</span>
        <span class="message__name">Architect</span>
        <time class="meta" datetime="2026-12-09T14:02">14:02</time>
      </header>
      <div class="message__body">
        ${trace()}
        ${markdown()}
        <div class="message__approval">${resolved ? receipt(ap) : card(ap, true)}</div>
        ${markdownTail()}
        ${model.live ? '' : messageActions()}
      </div>
    </li>`;
}

// Empty: new conversation welcome.
const welcome = () => `<li class="welcome" data-key="welcome">
    <span class="avatar avatar--bot avatar--hero" aria-hidden="true">Ar</span>
    <h2 class="welcome__name">Architect</h2>
    <p class="welcome__line">${esc(C.welcome)}</p>
  </li>`;

function threadHtml() {
  if (model.empty) return welcome();
  return [
    divider('d-today', 'Today'),
    ownerMessage(),
    model.state === 'idle' ? divider('d-new', 'New', true) : '',
    botMessage(),
  ].join('');
}

// Suggestions → Prompt Input (header: attachments · body: textarea · footer: tools + submit).
function dockHtml() {
  const list = model.live ? [] : C.suggestions[model.empty ? 'empty' : 'idle'];
  const pending = !model.empty && model.approval.status === 'pending';
  const hasContent = Boolean(model.draft) || model.attachment;
  // The pending approval owns the accent (one primary action per view); the
  // submit button is accent only when nothing else is waiting on the owner.
  const submitClass = model.live ? 'btn' : hasContent && !pending ? 'btn btn--primary' : 'btn';
  const suggestions = list.length
    ? `<div class="suggestions" data-key="suggestions" role="list" aria-label="Suggestions">${list.map((s) => `<button class="suggestion" type="button" role="listitem" data-act="suggest">${esc(s)}</button>`).join('')}</div>`
    : '';
  const rows = model.draft ? model.draft.split('\n').length : 1;
  return `${suggestions}
    <form class="prompt card" data-key="prompt" data-sig="${model.attachment}|${rows}" aria-label="Message Architect">
      ${model.attachment ? `<div class="prompt__header"><span class="attachment">
          ${icon('file-text', 'icon icon--sm')}<span class="attachment__name">${esc(C.attachment.name)}</span><span class="meta">${esc(C.attachment.size)}</span>
          <button class="attachment__remove" type="button" aria-label="Remove ${esc(C.attachment.name)}" title="Remove">${icon('x', 'icon icon--sm')}</button>
        </span></div>` : ''}
      <label class="sr-only" for="prompt-text">Message Architect</label>
      <textarea class="prompt__textarea" id="prompt-text" rows="${rows}" placeholder="Message Architect…">${esc(model.draft)}</textarea>
      <div class="prompt__footer">
        <button class="btn btn--plain btn--icon" type="button" aria-label="Attach" title="Attach">${icon('paperclip', 'icon')}</button>
        <button class="pill" type="button" aria-label="Permission mode: ask before acting" title="Permission mode">${icon('shield-check', 'icon icon--sm')}Ask first${icon('chevron-down', 'icon icon--sm pill__caret')}</button>
        <span class="prompt__spacer"></span>
        <button class="model" type="button" aria-label="Bot and model: Architect, opus" title="Bot and model">
          <span class="avatar avatar--bot avatar--xs" aria-hidden="true">Ar</span><span class="model__bot">Architect</span><span class="meta">opus</span>${icon('chevron-down', 'icon icon--sm pill__caret')}
        </button>
        <span class="kbd kbd--cap" aria-hidden="true">${model.live ? 'esc' : '↩'}</span>
        <button class="${submitClass} btn--icon prompt__submit" type="button" data-act="${model.live ? 'stop' : 'send'}"
          aria-label="${model.live ? 'Stop' : 'Send'}" title="${model.live ? 'Stop (Esc)' : 'Send (↩)'}" ${!model.live && !hasContent ? 'disabled' : ''}>
          ${morphIcon('submit', model.live ? 'square' : 'arrow-up', 'icon')}
        </button>
      </div>
    </form>`;
}

function render() {
  thread.innerHTML = threadHtml();
  dock.innerHTML = dockHtml();
  hydrateMorphs();
  root.dataset.state = model.state;
  $('#title-sub').textContent = model.empty ? 'new conversation' : 'private · opus';
}

// ─── Icon morphs (morphicons) ──────────────────────────────────────────
const morphs = new Map();
const morphPolicy = () => (root.dataset.motion === 'reduced' ? 'always' : root.dataset.motion === 'full' ? 'never' : 'user');
const iconSpring = () => ({ stiffness: parseFloat(token('--morph-stiffness')), damping: parseFloat(token('--morph-damping')) });

function hydrateMorphs() {
  for (const ph of document.querySelectorAll('#thread svg[data-morph], #dock svg[data-morph]')) {
    const key = ph.dataset.morph;
    const name = ph.dataset.icon;
    const slotted = morphs.get(key);
    if (!slotted) {
      morphs.set(key, { svg: ph, name, morph: createMorph(ph.querySelector('path'), icons[name], { reducedMotion: morphPolicy() }) });
      continue;
    }
    // A spinner that resolves keeps its current angle and settles upright.
    const wasSpinning = slotted.svg.classList.contains('is-spinning');
    const angle = wasSpinning ? getComputedStyle(slotted.svg).transform : 'none';
    slotted.svg.setAttribute('class', ph.getAttribute('class'));
    slotted.svg.dataset.icon = name;
    ph.replaceWith(slotted.svg);
    if (wasSpinning && !slotted.svg.classList.contains('is-spinning') && angle !== 'none' && travel()) {
      animate(slotted.svg, [{ transform: angle }, { transform: 'none' }], spring('enter'));
    }
    if (slotted.name !== name) {
      slotted.morph.reducedMotion = morphPolicy();
      slotted.morph.morphTo(icons[name], iconSpring());
      slotted.name = name;
    }
  }
}

// ─── Motion: FLIP + clip reveal + ghost, transform/opacity/clip-path only ─
const token = (name) => getComputedStyle(root).getPropertyValue(name).trim();
const ms = (name) => { const v = token(name); return v.endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000; };
const travel = () => parseFloat(token('--motion-travel') || '1');
const spring = (name) => ({ duration: ms(`--spring-${name}-duration`), easing: token(`--spring-${name}`) });
const curve = (name, dur) => ({ duration: ms(`--motion-${dur}`), easing: token(`--ease-${name}`) });
const running = new Set();

function animate(el, frames, opts) {
  const a = el.animate(frames, opts);
  running.add(a);
  a.finished.catch(() => {}).finally(() => running.delete(a));
  return a;
}

function settle() {
  for (const a of [...running]) a.cancel();
  ghosts.replaceChildren();
}

const keyed = () => [...document.querySelectorAll('#thread [data-key], #dock [data-key]')];

function snapshot() {
  const map = new Map();
  for (const el of keyed()) {
    map.set(el.dataset.key, { rect: el.getBoundingClientRect(), sig: el.dataset.sig || '', ghost: el.cloneNode(true) });
  }
  return map;
}

function placeGhost(b, layer) {
  const g = b.ghost;
  g.classList.add('ghost');
  g.removeAttribute('data-key');
  g.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  g.querySelectorAll('[data-morph]').forEach((n) => n.removeAttribute('data-morph'));
  g.inert = true;
  Object.assign(g.style, {
    left: `${b.rect.left - layer.left}px`, top: `${b.rect.top - layer.top}px`,
    width: `${b.rect.width}px`, height: `${b.rect.height}px`,
  });
  ghosts.append(g);
  return g;
}

const OUT = 16; // clip slack so shadows are not cut while animating (px, not motion)

function transition(mutate, { stagger = false } = {}) {
  settle();
  const before = snapshot();
  mutate();
  const layer = ghosts.getBoundingClientRect();
  const t = travel();
  const move = spring('default');
  const fade = curve('in', t ? 'base' : 'fast');
  let entering = 0;

  for (const el of keyed()) {
    const b = before.get(el.dataset.key);
    before.delete(el.dataset.key);
    const a = el.getBoundingClientRect();

    if (!b) { // entering: message enter
      const enter = spring('enter');
      const delay = stagger ? entering++ * ms('--motion-instant') * 0.5 : 0;
      animate(el, [{ opacity: 0 }, { opacity: 1 }], { ...curve('out', 'enter'), delay, fill: 'backwards' });
      if (t) animate(el, [{ transform: `translateY(${10 * t}px)` }, { transform: 'none' }], { ...enter, delay, fill: 'backwards' });
      continue;
    }

    const dy = b.rect.top - a.top;
    const grow = a.height - b.rect.height;
    const changed = b.sig !== (el.dataset.sig || '') || Math.abs(grow) > 0.5;

    if (changed && grow > 0.5) {
      // Growing (trace, detail, card details): reveal by clip, never by height.
      if (t) {
        animate(el, [
          { transform: `translateY(${dy}px)`, clipPath: `inset(-${OUT}px -${OUT}px ${grow - OUT}px -${OUT}px)` },
          { transform: 'none', clipPath: `inset(-${OUT}px -${OUT}px -${OUT}px -${OUT}px)` },
        ], move);
      } else {
        animate(el, [{ opacity: 0 }, { opacity: 1 }], curve('standard', 'fast'));
      }
    } else if (changed) {
      // Shrinking or swapped content: the old state leaves as a clipped ghost.
      const g = placeGhost(b, layer);
      const shrink = Math.max(0, -grow);
      animate(g, [{ opacity: 1 }, { opacity: 0 }], fade).finished.catch(() => {}).finally(() => g.remove());
      if (t) {
        animate(g, [
          { transform: 'none', clipPath: `inset(-${OUT}px)` },
          { transform: `translateY(${-dy}px)`, clipPath: `inset(-${OUT}px -${OUT}px ${shrink - OUT}px -${OUT}px)` },
        ], move);
        if (dy) animate(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], move);
      }
      animate(el, [{ opacity: 0 }, { opacity: 1 }], curve('out', 'base'));
    } else if (dy && t) {
      animate(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], move);
    }
  }

  for (const b of before.values()) { // leaving
    const g = placeGhost(b, layer);
    animate(g, [{ opacity: 1 }, { opacity: 0 }], fade).finished.catch(() => {}).finally(() => g.remove());
  }
}

// ─── Scroll (Message Scroller) ─────────────────────────────────────────
function scrollFor(state) {
  if (state === 'trace-expanded') {
    const owner = $('[data-key="m-owner"]', thread);
    scroller.scrollTop = owner ? owner.offsetTop - 24 : 0;
  } else {
    scroller.scrollTop = scroller.scrollHeight;
  }
  syncLatest();
}
function syncLatest() {
  const away = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 48;
  latest.hidden = !away || model.empty;
  latest.style.bottom = `${dock.offsetHeight + 8}px`;
}
scroller.addEventListener('scroll', syncLatest, { passive: true });
// Glide to the latest message: CSS scroll-behavior (off under reduced motion).
latest.addEventListener('click', () => {
  scroller.classList.add('is-gliding');
  scroller.scrollTop = scroller.scrollHeight;
  scroller.addEventListener('scrollend', () => scroller.classList.remove('is-gliding'), { once: true });
});

// ─── Actions ───────────────────────────────────────────────────────────
function update(fn, opts) { transition(() => { fn(); render(); }, opts); syncLatest(); }

function decide(decision) {
  const ap = model.approval;
  if (ap.status !== 'pending' && ap.status !== 'failed') return;
  clearTimeout(ackTimer);
  if (decision === 'deny') {
    update(() => { ap.status = 'denied'; ap.decision = 'deny'; ap.expanded = false; });
    announce('Denied.');
    return;
  }
  update(() => { ap.status = 'approving'; ap.decision = decision; });
  announce('Sending to Codex…');
  ackTimer = setTimeout(() => {
    update(() => { ap.status = 'approved'; ap.expanded = false; });
    announce(decision === 'task' ? 'Allowed for approval-relay.' : 'Allowed once.');
  }, SIMULATED_ACK_DELAY);
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || !(thread.contains(btn) || dock.contains(btn))) return;
  switch (btn.dataset.act) {
    case 'trace': update(() => { model.traceOpen = !model.traceOpen; }); break;
    case 'line': update(() => {
      const id = btn.dataset.id;
      if (model.openLines.has(id)) model.openLines.delete(id); else model.openLines.add(id);
    }); break;
    case 'stop': setState('idle'); announce('Stopped. Reply kept.'); break;
    case 'suggest': if (model.empty) setState('streaming', { stagger: true }); break;
    case 'toggle': update(() => { model.approval.expanded = !model.approval.expanded; }); break;
    case 'once': decide('once'); break;
    case 'task': decide('task'); break;
    case 'deny': decide('deny'); break;
    case 'retry': decide('once'); break;
    default: break;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'prompt-text') model.draft = e.target.value;
  if (e.target.dataset.note) model.approval.note = e.target.value;
});

// Shortcuts (proposals, see spec.md): ↩ send · ⇧↩ newline · Esc stop · ⌘↩ / ⌥⌘↩ / ⌘⌫ approval card.
document.addEventListener('keydown', (e) => {
  const inField = e.target.matches('input, textarea');
  if (e.metaKey && e.key === 'Enter') { e.preventDefault(); decide(e.altKey ? 'task' : 'once'); return; }
  if (e.metaKey && e.key === 'Backspace' && !inField) { e.preventDefault(); decide('deny'); return; }
  if (e.key === 'Escape' && model.live) { e.preventDefault(); setState('idle'); announce('Stopped. Reply kept.'); return; }
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'prompt-text') e.preventDefault();
});

// ─── State switching (URL + dev controls) ──────────────────────────────
function setState(name, { animate: withMotion = true, stagger = false } = {}) {
  stateName = name;
  clearTimeout(ackTimer);
  const apply = () => { model = modelFor(name); render(); };
  if (withMotion) transition(apply, { stagger }); else apply();
  scrollFor(name);
  const url = new URL(location.href);
  url.searchParams.set('state', name);
  history.replaceState(null, '', url);
  announce({ streaming: 'Architect is writing.', idle: 'Reply finished.', 'trace-expanded': 'Steps expanded.', empty: 'New conversation.' }[name]);
  syncControls();
}

let direction = root.dataset.direction;
async function setDirection(id) {
  if (!DIRECTIONS.includes(id) || id === direction) return;
  direction = id;
  root.dataset.direction = id;
  const swap = (sel, href) => new Promise((resolve) => {
    const old = $(sel);
    const next = old.cloneNode();
    next.href = href;
    next.addEventListener('load', resolve, { once: true });
    next.addEventListener('error', resolve, { once: true });
    old.after(next);
    next.addEventListener('load', () => old.remove(), { once: true });
  });
  await Promise.all([swap('#css-tokens', `../../directions/${id}/tokens.css`), swap('#css-direction', `../../directions/${id}/components.css`)]);
  const url = new URL(location.href);
  url.searchParams.set('direction', id);
  history.replaceState(null, '', url);
  scrollFor(stateName);
  syncControls();
}

function setTheme(v) { if (v === 'auto') delete root.dataset.theme; else root.dataset.theme = v; syncControls(); }
function setMotion(v) { if (v === 'auto') delete root.dataset.motion; else root.dataset.motion = v; syncControls(); }

function replay() {
  settle();
  thread.innerHTML = '';
  dock.innerHTML = '';
  transition(render, { stagger: true });
  scrollFor(stateName);
}

let controls = null;
function buildControls() {
  controls = document.createElement('div');
  controls.className = 'controls hud';
  controls.setAttribute('role', 'toolbar');
  controls.setAttribute('aria-label', 'Prototype controls');
  const seg = (label, key, values, name = (v) => v) => `<div class="controls__row"><span class="controls__label">${label}</span>
    <div class="segmented" data-group="${key}" data-row="${label.toLowerCase()}">${values.map((v) => `<button type="button" data-value="${v}">${name(v)}</button>`).join('')}</div></div>`;
  controls.innerHTML = `${seg('Direction', 'direction', DIRECTIONS.filter((d) => !d.includes('-')))}${seg('Palette', 'direction', DIRECTIONS.filter((d) => d === 'blend' || d.startsWith('blend-')), (d) => (d === 'blend' ? 'original' : d.slice(6)))}${seg('State', 'state', STATES)}
    <div class="controls__row">${seg('Theme', 'theme', ['auto', 'light', 'dark'])}${seg('Motion', 'motion', ['auto', 'full', 'reduced'])}
      <button class="btn" type="button" data-replay>Replay entrance</button></div>`;
  controls.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-replay')) return replay();
    const group = b.closest('[data-group]')?.dataset.group;
    if (group === 'direction') setDirection(b.dataset.value);
    if (group === 'state') setState(b.dataset.value);
    if (group === 'theme') setTheme(b.dataset.value);
    if (group === 'motion') setMotion(b.dataset.value);
  });
  document.body.append(controls);
}

function syncControls() {
  if (!controls) return;
  const current = { direction, state: stateName, theme: root.dataset.theme || 'auto', motion: root.dataset.motion || 'auto' };
  for (const g of controls.querySelectorAll('[data-group]')) {
    for (const b of g.querySelectorAll('button')) {
      const v = b.dataset.value, cur = current[g.dataset.group];
      // The Direction row keeps a palette variant's base pressed (blend-mono-red → blend).
      b.setAttribute('aria-pressed', String(v === cur || (g.dataset.row === 'direction' && cur.startsWith(`${v}-`))));
    }
  }
}

// ─── Boot ──────────────────────────────────────────────────────────────
async function boot() {
  C = await (await fetch(new URL('content.json', import.meta.url))).json();
  for (const el of document.querySelectorAll('[data-icon]:not(svg)')) el.outerHTML = icon(el.dataset.icon, el.dataset.class);
  if (['light', 'dark'].includes(params.get('theme'))) root.dataset.theme = params.get('theme');
  if (['reduced', 'full'].includes(params.get('motion'))) root.dataset.motion = params.get('motion');
  if (params.get('controls') === '1') buildControls();
  setState(stateName, { animate: false });
  await document.fonts.ready;
  scrollFor(stateName);
  root.dataset.ready = 'true';
}
boot();
