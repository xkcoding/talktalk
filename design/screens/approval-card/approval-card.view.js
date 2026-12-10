/* Approval card view — pure templates shared by every screen that shows an
 * approval card (approval-card, conversation). No DOM access, no motion: a
 * screen renders these strings, then adopts [data-morph] icons as persistent
 * morphicons slots (see approval-card.js hydrateMorphs). Maps to the future
 * ApprovalCard / ApprovalReceipt / ApprovalPeek components. */
import { canonicalD } from '../../vendor/morphicons/dom.js';
import { icons } from '../../vendor/icons.js';

export const REASONS = {
  scope:        { tier: 1, label: 'Outside scope', icon: 'square-dashed' },
  external:     { tier: 2, label: 'External',      icon: 'arrow-up-right' },
  irreversible: { tier: 3, label: 'Irreversible',  icon: 'trash-2' },
  credential:   { tier: 3, label: 'Credential',    icon: 'key-round' },
};

export const REQUESTS = {
  push: {
    agent: 'Codex', mono: 'Cx', lane: 'approval-relay', time: '14:02', expiredAt: '14:32',
    kind: 'command', command: 'git push origin change/add-approval-relay',
    impact: '3 commits → github.com/xkcoding/talktalk',
    reasons: [
      { type: 'external', text: 'Visible outside this Mac' },
      { type: 'scope', text: 'Lane scope: local edits and tests' },
    ],
    facts: [
      ['a41c9e2', 'feat(relay): persist decision before delivery'],
      ['7d03b18', 'test(relay): cover expired approvals'],
      ['e5f2a90', 'docs(relay): document lane routing'],
    ],
  },
  rmbuild: {
    agent: 'omp', mono: 'om', lane: 'build-cache', time: '14:03', expiredAt: '14:33',
    kind: 'command', command: 'rm -rf build/',
    impact: '214 files · 38.2 MB · not tracked by git',
    reasons: [{ type: 'irreversible', text: 'Untracked by git — cannot be restored' }],
    facts: [['build/app/', '162 files'], ['build/cache/', '51 files'], ['build/.stamp', '1 file']],
  },
  ciedit: {
    agent: 'Claude Code', mono: 'CC', lane: 'ci-matrix', time: '14:04', expiredAt: '14:34',
    kind: 'file', file: '.github/workflows/ci.yml', add: 3, del: 1,
    impact: 'runs-on: ubuntu-latest → macos-15',
    reasons: [{ type: 'scope', text: 'Lane scope: src/ and tests/ only' }],
    diff: [['-', '    runs-on: ubuntu-latest'], ['+', '    runs-on: macos-15'], ['+', '    strategy:'], ['+', '      matrix: { arch: [arm64] }']],
  },
};

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Static icon: one <path> with the icon's canonical d (Lucide 24-unit grid).
export const icon = (name, cls = 'icon icon--sm') =>
  `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${canonicalD(icons[name])}"/></svg>`;
// Morph slot: rendered like a static icon, then adopted by hydrateMorphs().
export const morphIcon = (key, name, cls = 'icon') =>
  `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" data-morph="${key}" data-icon="${name}"><path d="${canonicalD(icons[name])}"/></svg>`;
export const chip = (reason) => {
  const r = REASONS[reason.type];
  return `<span class="chip" data-tier="${r.tier}">${icon(r.icon)}${r.label}</span>`;
};
// The status glyph: risk icon while open, outcome icon once resolved.
export const outcomeIcon = { approved: 'check', denied: 'x', expired: 'clock', failed: 'triangle-alert' };
export const outcomeTone = { approved: 'ok', denied: 'muted', expired: 'muted', failed: 'danger' };
export const glyph = (it, cls = 'glyph') => {
  const r = REASONS[topReason(it.req).type];
  const name = outcomeIcon[it.status] || r.icon;
  const tone = outcomeTone[it.status] || r.tier;
  return `<span class="${cls}" data-tone="${tone}" aria-hidden="true">${morphIcon(`${it.id}:status`, name)}</span>`;
};
export const tierWord = (req, id = '') => {
  const r = REASONS[topReason(req).type];
  return `<span class="approval__tier" data-tier="${r.tier}"${id ? ` id="${id}"` : ''}>${r.label}</span>`;
};

// ─── Templates ───────────────────────────────────────────────────────
export function preview(req) {
  if (req.kind === 'file') {
    return `<div class="code code--file">${icon('file-text')}<code>${esc(req.file)}</code>
      <span class="diffstat t-num"><span class="add">+${req.add}</span> <span class="del">−${req.del}</span></span></div>`;
  }
  return `<div class="code"><span class="code__prompt" aria-hidden="true">$</span><code>${esc(req.command)}</code></div>`;
}

export function details(it) {
  const req = it.req;
  const reasons = req.reasons.map((r) => `<li>${chip(r)}<span>${esc(r.text)}</span></li>`).join('');
  const body = req.diff
    ? `<ol class="code diff" aria-label="Diff">${req.diff.map(([op, line]) => `<li data-op="${op}"><span class="sr-only">${op === '+' ? 'added' : 'removed'}</span>${esc(op)} ${esc(line)}</li>`).join('')}</ol>`
    : `<ul class="facts">${req.facts.map(([k, v]) => `<li><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></li>`).join('')}</ul>`;
  return `<div class="approval__details" id="${it.id}-details">
    <ul class="reasons" aria-label="Why approval is needed">${reasons}</ul>
    ${body}
    <label class="sr-only" for="${it.id}-note">Note for ${esc(req.agent)}</label>
    <input class="field" id="${it.id}-note" data-note="${it.id}" type="text" autocomplete="off"
      placeholder="Note for ${esc(req.agent)} — ↩ to deny" value="${esc(it.note)}" ${it.status === 'approving' ? 'disabled' : ''} />
  </div>`;
}

export function actions(it, active) {
  const req = it.req;
  const tier = tierOf(req);
  const busy = it.status === 'approving';
  const kbd = (k) => (active ? `<span class="kbd">${k}</span>` : '');
  const toggle = `<button class="btn btn--plain btn--icon approval__toggle" type="button" data-act="toggle"
    aria-expanded="${it.expanded}" aria-controls="${it.id}-details" aria-label="Details" title="Details (Space)" ${busy ? 'disabled' : ''}>${morphIcon(`${it.id}:chevron`, it.expanded ? 'chevron-up' : 'chevron-down')}</button>`;

  if (it.status === 'failed') {
    return `<p class="approval__error" role="alert">Allow Once not delivered — ${esc(req.lane)} lane disconnected.</p>
      <footer class="approval__actions">
        <button class="btn btn--primary" type="button" data-act="retry">${icon('rotate-cw')}Retry ${kbd('⌘↩')}</button>
        <button class="btn" type="button" data-act="deny">Deny ${kbd('⌘⌫')}</button>
        <span class="approval__spacer"></span>${toggle}
      </footer>`;
  }

  const chosen = (d) => (busy && it.decision === d ? ' data-chosen' : '');
  const spin = (d, k) => (busy && it.decision === d ? icon('loader-circle', 'icon spinner') : kbd(k));
  // Tier 3 (irreversible / credential): no blanket "for task" grant, no accent nudge toward allowing.
  const once = `<button class="btn ${tier === 3 ? 'btn--destructive' : 'btn--primary'}" type="button" data-act="once"${chosen('once')} ${busy ? 'disabled' : ''}>Allow Once ${spin('once', '⌘↩')}</button>`;
  const task = tier === 3 ? '' : `<button class="btn" type="button" data-act="task"${chosen('task')} ${busy ? 'disabled' : ''}>Allow for Task ${spin('task', '⌥⌘↩')}</button>`;
  const deny = `<button class="btn" type="button" data-act="deny" ${busy ? 'disabled' : ''}>Deny ${kbd('⌘⌫')}</button>`;
  const middle = busy && it.slow ? `<span class="approval__hint">Waiting for ${esc(req.agent)} to confirm…</span>` : '<span class="approval__spacer"></span>';
  return `<footer class="approval__actions">${once}${task}${deny}${middle}${toggle}</footer>`;
}

export function card(it, active) {
  const req = it.req;
  const expired = it.status === 'expired';
  const foot = expired
    ? `<footer class="approval__status"><strong>Expired</strong> · ${esc(req.agent)} stopped waiting at ${esc(req.expiredAt)}</footer>`
    : actions(it, active);
  return `<article class="approval card" data-key="${it.id}" data-kind="card" data-sig="${it.status}|${it.expanded}|${it.slow}|${active}"
      data-state="${it.status}" data-tier="${tierOf(req)}" ${active ? 'data-active' : ''}
      tabindex="${expired ? -1 : 0}" ${expired ? 'inert' : ''} ${it.status === 'approving' ? 'aria-busy="true"' : ''}
      aria-labelledby="${it.id}-who" aria-describedby="${it.id}-risk ${it.id}-what">
    <header class="approval__head">
      ${glyph(it)}
      <h3 class="approval__who" id="${it.id}-who"><span>${esc(req.agent)}</span>${icon('chevron-right', 'icon icon--sm approval__sep')}<span class="approval__lane">${esc(req.lane)}</span></h3>
      ${tierWord(req, `${it.id}-risk`)}
      <time class="approval__time t-num" datetime="2026-12-09T${req.time}">${req.time}</time>
    </header>
    <div class="approval__what" id="${it.id}-what">
      ${preview(req)}
      <p class="approval__impact">${esc(req.impact)}</p>
    </div>
    ${foot}
    ${it.expanded && !expired ? details(it) : ''}
  </article>`;
}

export function receipt(it) {
  const req = it.req;
  const denied = it.status === 'denied';
  const verb = denied ? 'Denied' : it.decision === 'task' ? `Allowed for ${esc(req.lane)}` : 'Allowed once';
  return `<div class="receipt" data-key="${it.id}" data-kind="receipt" data-sig="${it.status}" data-outcome="${it.status}" tabindex="-1"
      aria-label="${verb}: ${esc(subject(req))}, ${esc(req.agent)}, ${req.time}">
    ${glyph(it, 'glyph glyph--sm')}
    <span class="receipt__verb">${verb}</span>
    <code class="receipt__what">${esc(subject(req))}</code>
    <span class="receipt__meta t-num">${esc(req.agent)} · ${req.time}</span>
    ${it.note ? `<q class="receipt__note">${esc(it.note)}</q>` : ''}
  </div>`;
}

export function peek(it, depth) {
  const req = it.req;
  const r = topReason(req);
  return `<div class="peek-wrap" data-key="${it.id}" data-kind="peek" data-sig="peek" style="--depth:${depth}" role="listitem">
    <button class="peek" type="button" data-act="focus" data-id="${it.id}"
      aria-label="${esc(req.agent)}, ${esc(req.lane)}: ${esc(subject(req))}. ${REASONS[r.type].label}.">
      ${glyph(it, 'glyph glyph--sm')}
      <span class="peek__who">${esc(req.agent)}</span><span>${esc(req.lane)}</span>
      <code class="peek__what">${esc(subject(req))}</code>
      ${tierWord(req)}
    </button>
  </div>`;
}

// Model helpers shared with screens.
export const tierOf = (req) => Math.max(...req.reasons.map((r) => REASONS[r.type].tier));
export const topReason = (req) => req.reasons.reduce((a, b) => (REASONS[b.type].tier > REASONS[a.type].tier ? b : a));
export const subject = (req) => (req.kind === 'file' ? req.file : req.command);
