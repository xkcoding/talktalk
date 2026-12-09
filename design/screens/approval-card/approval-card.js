/* Approval card prototype. Every state is reachable via ?state=<name>; the
 * direction via ?direction=<id>. Motion values are read from tokens
 * (getComputedStyle); no literals here.
 *
 * Icons are Lucide IconNodes (data). Status glyphs and the details chevron
 * are persistent morphicons slots: the same <svg> survives re-renders and
 * morphs to the next icon (risk → check / x / clock / alert). This is the
 * only JS-driven motion (ADR 0001 M1 exception: icon morphs only, spring from
 * --morph-stiffness/--morph-damping, settles ≤ 400 ms, follows the OS
 * reduced-motion setting). Card templates live in approval-card.view.js so
 * other screens (conversation) render the same component. */
import { createMorph } from '../../vendor/morphicons/dom.js';
import { icons } from '../../vendor/icons.js';
import { REQUESTS, icon, card, receipt, peek, tierOf, subject } from './approval-card.view.js';

  // ─── Demo timing (simulated system latency, not motion) ──────────────
  const SIMULATED_ACK_DELAY = 900;   // agent acknowledges a decision
  const SLOW_NOTICE_AFTER = 15000;   // "still waiting" notice (state-coverage)
  const GIVE_UP_AFTER = 60000;       // stop the spinner and report failure

  const STATES = ['pending', 'pending-expanded', 'approving', 'approved', 'denied', 'expired', 'failed', 'queued'];
  const DIRECTIONS = globalThis.TALKTALK_DIRECTIONS; // screens/directions.js

  // ─── Model ───────────────────────────────────────────────────────────
  const item = (id, req, status = 'pending', extra = {}) =>
    ({ id, req: REQUESTS[req], status, decision: null, note: '', expanded: false, slow: false, ...extra });

  function modelFor(state) {
    const push = item('ap-push', 'push');
    switch (state) {
      case 'pending-expanded': push.expanded = true; break;
      case 'approving': push.status = 'approving'; push.decision = 'once'; break;
      case 'approved': push.status = 'approved'; push.decision = 'once'; break;
      case 'denied': push.status = 'denied'; push.decision = 'deny'; push.note = 'Hold the push — I’ll review the diff first.'; break;
      case 'expired': push.status = 'expired'; break;
      case 'failed': push.status = 'failed'; push.decision = 'once'; break;
      case 'queued': return { items: [push, item('ap-rm', 'rmbuild'), item('ap-ci', 'ciedit')], activeId: 'ap-push' };
      default: break;
    }
    return { items: [push], activeId: 'ap-push' };
  }

  const params = new URLSearchParams(location.search);
  let stateName = STATES.includes(params.get('state')) ? params.get('state') : 'pending';
  let model = modelFor(stateName);
  const timers = new Map();

  const isOpen = (it) => it.status === 'pending' || it.status === 'approving' || it.status === 'failed';
  const openItems = () => model.items.filter(isOpen);
  const activeItem = () => model.items.find((it) => it.id === model.activeId && isOpen(it)) || null;

  // ─── DOM helpers ─────────────────────────────────────────────────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const root = document.documentElement;
  const win = $('#window');
  const timeline = $('#timeline');
  const slot = $('#slot');
  const ghosts = $('#ghosts');
  const live = $('#live');
  const announce = (text) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = text; }); };


  // Resolved items (receipts, expired cards) settle above the live queue in the
  // order they resolved; open items always sit at the bottom, newest edge of the timeline.
  let resolvedSeq = 0;
  const markResolved = (it) => { it.resolvedAt = ++resolvedSeq; };

  function html() {
    const resolved = model.items.filter((it) => !isOpen(it));
    resolved.forEach((it) => { if (it.resolvedAt == null) markResolved(it); });
    resolved.sort((a, b) => a.resolvedAt - b.resolvedAt);
    const out = resolved.map((it) => (it.status === 'expired' ? card(it, false) : receipt(it)));
    const open = openItems();
    if (open.length) {
      const active = activeItem() || open[0];
      model.activeId = active.id;
      const rest = open.filter((o) => o !== active);
      out.push(!rest.length ? card(active, true) : `<div class="queue" role="list" aria-label="${open.length} approvals waiting">
          <div role="listitem" style="display:contents">${card(active, true)}</div>
          ${rest.map((o, i) => peek(o, i + 1)).join('')}
        </div>`);
    }
    return out.join('');
  }

  function render() {
    slot.innerHTML = html();
    hydrateMorphs();
    const open = activeItem() || openItems()[0];
    if (open) win.dataset.waiting = String(tierOf(open.req)); else delete win.dataset.waiting;
    timeline.scrollTop = timeline.scrollHeight;
  }

  // ─── Icon morphs (morphicons) ────────────────────────────────────────
  // One persistent <svg> per slot key. On re-render the new placeholder is
  // swapped for the existing element, which then morphs to the new icon.
  const morphs = new Map();
  const morphPolicy = () => (root.dataset.motion === 'reduced' ? 'always' : root.dataset.motion === 'full' ? 'never' : 'user');
  const iconSpring = () => ({ stiffness: parseFloat(token('--morph-stiffness')), damping: parseFloat(token('--morph-damping')) });

  function hydrateMorphs() {
    for (const ph of slot.querySelectorAll('svg[data-morph]')) {
      const key = ph.dataset.morph;
      const name = ph.dataset.icon;
      const slotted = morphs.get(key);
      if (!slotted) {
        morphs.set(key, { svg: ph, name, morph: createMorph(ph.querySelector('path'), icons[name], { reducedMotion: morphPolicy() }) });
        continue;
      }
      slotted.svg.setAttribute('class', ph.getAttribute('class'));
      slotted.svg.dataset.icon = name;
      ph.replaceWith(slotted.svg);
      if (slotted.name !== name) {
        slotted.morph.reducedMotion = morphPolicy();
        slotted.morph.morphTo(icons[name], iconSpring());
        slotted.name = name;
      }
    }
  }

  // ─── Motion (FLIP + ghost crossfade, transform/opacity/clip only) ────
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

  function snapshot() {
    const map = new Map();
    for (const el of timeline.querySelectorAll('[data-key]')) {
      if (el.closest('.ghost')) continue;
      const inSlot = slot.contains(el);
      map.set(el.dataset.key, {
        rect: el.getBoundingClientRect(),
        kind: el.dataset.kind || 'static',
        sig: el.dataset.sig || '',
        ghost: inSlot ? el.cloneNode(true) : null,
      });
    }
    return map;
  }

  function placeGhost(b, layer) {
    const g = b.ghost;
    g.classList.add('ghost');
    g.removeAttribute('data-key');
    g.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    g.querySelectorAll('[data-morph]').forEach((n) => n.removeAttribute('data-morph'));
    g.removeAttribute('id');
    g.inert = true;
    Object.assign(g.style, {
      left: `${b.rect.left - layer.left}px`, top: `${b.rect.top - layer.top}px`,
      width: `${b.rect.width}px`, height: `${b.rect.height}px`,
    });
    ghosts.append(g);
    return g;
  }

  function transition(mutate) {
    settle();
    const before = snapshot();
    mutate();
    const layer = ghosts.getBoundingClientRect();
    const t = travel();
    const move = spring('default');
    const fade = curve('in', t ? 'base' : 'fast');

    for (const el of timeline.querySelectorAll('[data-key]')) {
      if (el.closest('.ghost')) continue;
      const b = before.get(el.dataset.key);
      before.delete(el.dataset.key);
      const a = el.getBoundingClientRect();

      if (!b) { // entering
        const enter = spring('enter');
        animate(el, [{ opacity: 0 }, { opacity: 1 }], curve('out', 'enter'));
        if (t) animate(el, [{ transform: `translateY(${12 * t}px) scale(${1 - 0.02 * t})` }, { transform: 'none' }], enter);
        continue;
      }

      const dy = b.rect.top - a.top;
      const changed = b.kind !== (el.dataset.kind || 'static') || b.sig !== (el.dataset.sig || '') || Math.abs(b.rect.height - a.height) > 0.5;

      if (changed && b.ghost) {
        const g = placeGhost(b, layer);
        const grow = Math.max(0, a.height - b.rect.height);
        const shrink = Math.max(0, b.rect.height - a.height);
        const ga = [animate(g, [{ opacity: 1 }, { opacity: 0 }], fade)];
        if (t) {
          ga.push(animate(g, [
            { transform: 'none', clipPath: 'inset(-16px -16px -16px -16px)' },
            { transform: `translateY(${a.top - b.rect.top}px)`, clipPath: `inset(-16px -16px ${shrink - 16}px -16px)` },
          ], move));
          animate(el, [
            { transform: `translateY(${dy}px)`, clipPath: `inset(-16px -16px ${grow - 16}px -16px)` },
            { transform: 'none', clipPath: 'inset(-16px -16px -16px -16px)' },
          ], move);
        }
        Promise.allSettled(ga.map((x) => x.finished)).then(() => g.remove());
      } else if (dy && t) {
        animate(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], move);
      }
    }

    for (const b of before.values()) { // leaving
      if (!b.ghost) continue;
      const g = placeGhost(b, layer);
      animate(g, [{ opacity: 1 }, { opacity: 0 }], fade).finished.catch(() => {}).finally(() => g.remove());
    }
  }

  // ─── Actions ─────────────────────────────────────────────────────────
  const byId = (id) => model.items.find((it) => it.id === id);
  const focusInSlot = () => slot.contains(document.activeElement);

  function update(fn, { focus } = {}) {
    const hadFocus = focusInSlot();
    transition(() => { fn(); render(); });
    if (focus || hadFocus) {
      const target = focus ? $(focus, slot) : null;
      (target || $('.approval[data-active]', slot) || $('.receipt:last-of-type', slot))?.focus({ preventScroll: true });
    }
  }

  function clearTimers(id) {
    for (const t of timers.get(id) || []) clearTimeout(t);
    timers.delete(id);
  }

  function decide(it, decision) {
    if (!it || !(it.status === 'pending' || it.status === 'failed')) return;
    if (decision === 'task' && tierOf(it.req) === 3) return;
    if (decision === 'deny') {
      clearTimers(it.id);
      update(() => { it.status = 'denied'; it.decision = 'deny'; it.expanded = false; advance(it); });
      announce(`Denied ${subject(it.req)}${it.note ? ' with a note' : ''}.`);
      return;
    }
    update(() => { it.status = 'approving'; it.decision = decision; it.slow = false; }, { focus: '.approval[data-active]' });
    announce(`Sending to ${it.req.agent}…`);
    clearTimers(it.id);
    const pending = [
      setTimeout(() => { update(() => { it.slow = true; }); announce(`Waiting for ${it.req.agent} to confirm.`); }, SLOW_NOTICE_AFTER),
      setTimeout(() => {
        clearTimers(it.id);
        update(() => { it.status = 'failed'; it.slow = false; });
        announce('Not delivered.');
      }, GIVE_UP_AFTER),
    ];
    // ?ack=never keeps the agent silent so the slow notice and failure path can be reviewed.
    if (params.get('ack') !== 'never') {
      pending.push(setTimeout(() => {
        clearTimers(it.id);
        update(() => { it.status = 'approved'; it.expanded = false; advance(it); });
        announce(decision === 'task' ? `Allowed for ${it.req.lane}.` : 'Allowed once.');
      }, SIMULATED_ACK_DELAY));
    }
    timers.set(it.id, pending);
  }

  function advance(resolved) {
    if (model.activeId !== resolved.id) return;
    const next = openItems().find((o) => o !== resolved);
    if (next) model.activeId = next.id;
  }

  function toggle(it) {
    if (!it || it.status === 'approving' || it.status === 'expired') return;
    update(() => { it.expanded = !it.expanded; }, { focus: '.approval[data-active]' });
  }

  function focusItem(id) {
    const it = byId(id);
    if (!it || !isOpen(it)) return;
    update(() => { model.activeId = id; }, { focus: '.approval[data-active]' });
  }

  slot.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const host = btn.closest('.approval');
    const it = host ? byId(host.dataset.key) : null;
    switch (btn.dataset.act) {
      case 'once': decide(it, 'once'); break;
      case 'task': decide(it, 'task'); break;
      case 'deny': decide(it, 'deny'); break;
      case 'retry': decide(it, it.decision === 'task' ? 'task' : 'once'); break;
      case 'toggle': toggle(it); break;
      case 'focus': focusItem(btn.dataset.id); break;
      default: break;
    }
  });

  slot.addEventListener('input', (e) => {
    const id = e.target.dataset.note;
    if (id) byId(id).note = e.target.value;
  });

  // Proposed shortcuts (owner to confirm): see spec.md.
  document.addEventListener('keydown', (e) => {
    const it = activeItem();
    const inField = e.target.matches('input, textarea');
    if (e.metaKey && e.key === 'Enter') {
      if (!it) return;
      e.preventDefault();
      decide(it, it.status === 'failed' ? (it.decision === 'task' ? 'task' : 'once') : e.altKey ? 'task' : 'once');
    } else if (e.metaKey && e.key === 'Backspace' && !inField) {
      if (!it) return;
      e.preventDefault();
      decide(it, 'deny');
    } else if (inField && e.key === 'Enter' && e.target.dataset.note) {
      e.preventDefault();
      decide(byId(e.target.dataset.note), 'deny');
    } else if (e.key === 'Escape') {
      if (inField) $('.approval[data-active]', slot)?.focus();
      else if (it?.expanded) toggle(it);
    } else if (e.key === ' ' && !inField && (e.target === document.body || e.target.classList.contains('approval'))) {
      if (!it) return;
      e.preventDefault();
      toggle(it);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !inField && slot.contains(e.target)) {
      const open = openItems();
      if (open.length < 2 || !it) return;
      e.preventDefault();
      const i = open.indexOf(it);
      focusItem(open[(i + (e.key === 'ArrowDown' ? 1 : open.length - 1)) % open.length].id);
    }
  });

  // ─── State switching (URL + dev controls) ────────────────────────────
  function setState(name, { animate: withMotion = true } = {}) {
    stateName = name;
    for (const id of [...timers.keys()]) clearTimers(id);
    const apply = () => { model = modelFor(name); render(); };
    if (withMotion) transition(apply); else apply();
    const url = new URL(location.href);
    url.searchParams.set('state', name);
    history.replaceState(null, '', url);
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
    syncControls();
  }

  function setTheme(v) { if (v === 'auto') delete root.dataset.theme; else root.dataset.theme = v; syncControls(); }
  function setMotion(v) { if (v === 'auto') delete root.dataset.motion; else root.dataset.motion = v; syncControls(); }

  function replay() {
    settle();
    slot.innerHTML = '';
    transition(render);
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

  // ─── Boot ────────────────────────────────────────────────────────────
  async function boot() {
    for (const el of document.querySelectorAll('#list [data-icon]')) el.outerHTML = icon(el.dataset.icon, el.dataset.class);
    if (['light', 'dark'].includes(params.get('theme'))) root.dataset.theme = params.get('theme');
    if (['reduced', 'full'].includes(params.get('motion'))) root.dataset.motion = params.get('motion');
    if (params.get('controls') === '1') buildControls();
    setState(stateName, { animate: false });
    await document.fonts.ready;
    root.dataset.ready = 'true';
  }
  boot();
