/* Tiny UI kit: element builder, toasts, confirm dialog, panel (sheet) manager.
 * No framework: panels re-render their own body when their data changes. */
import { icon } from './icons.js';

/* h('div', {class:'x', onclick: fn}, child, 'text', ...) */
export function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
        if (kid == null || kid === false) continue;
        el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
}
export const iconEl = (name, cls) => { const s = document.createElement('span'); s.className = 'fr-ico'; s.innerHTML = icon(name, cls); return s; };

/* ---------- toasts ---------- */
let toastBox = null;
export function toast(msg, { actions = [], timeout = 4500, tone = '', iconName = '' } = {}) {
    if (!toastBox) {
        toastBox = h('div', { class: 'fr-toasts', role: 'status', 'aria-live': 'polite' });
        document.body.appendChild(toastBox);
    }
    const t = h('div', { class: 'fr-toast ' + tone },
        iconName ? iconEl(iconName) : null,
        h('div', { class: 'fr-toast-msg' }, msg));
    let timer;
    const close = () => {
        clearTimeout(timer);
        t.classList.add('out');
        setTimeout(() => t.remove(), 260);
    };
    actions.forEach(a => t.appendChild(h('button', { class: 'fr-toast-btn', type: 'button', onclick: () => { close(); a.run(); } }, a.label)));
    t.appendChild(h('button', { class: 'fr-toast-x', type: 'button', 'aria-label': 'Dismiss', onclick: close, html: icon('close') }));
    toastBox.appendChild(t);
    while (toastBox.children.length > 4) toastBox.firstChild.remove();
    if (timeout) timer = setTimeout(close, timeout);
    return close;
}

/* ---------- confirm dialog (native <dialog>, keyboard + focus handled by the browser) ---------- */
export function confirmDialog({ title, body = '', confirm = 'Confirm', cancel = 'Cancel', danger = false }) {
    return new Promise(resolve => {
        const d = h('dialog', { class: 'fr-dialog' },
            h('h3', null, title),
            body ? h('p', null, body) : null,
            h('div', { class: 'fr-dialog-actions' },
                h('button', { class: 'fr-btn', type: 'button', value: 'no', onclick: () => d.close('no') }, cancel),
                h('button', { class: 'fr-btn ' + (danger ? 'danger' : 'primary'), type: 'button', onclick: () => d.close('yes') }, confirm)));
        d.addEventListener('close', () => { resolve(d.returnValue === 'yes'); d.remove(); });
        document.body.appendChild(d);
        if (d.showModal) d.showModal(); else resolve(window.confirm(title + '\n' + body));
    });
}

/* ---------- panels ---------- */
const panels = new Map();
let rail, railAnchor = null, sheet, sheetBody, sheetTitle, scrim, current = null, cleanup = null, lastFocus = null;
const wideMQ = window.matchMedia('(min-width: 1200px)');

export function isWide() { return wideMQ.matches; }
export function onWideChange(fn) { wideMQ.addEventListener('change', fn); }

export function registerPanel(def) { panels.set(def.id, def); }

/* The navigation rail. Built once, appended to <body>, position: fixed at EVERY width, so it never
 * jumps when the window is resized or the page is zoomed (2026-12-10: it used to live inside the
 * chat card below 1200px and move to the left edge above it, so zooming in made it hop around).
 *   >= 600px  a column pinned to the top-left corner (labels drop when the window is short)
 *   <  600px  a bar pinned to the bottom edge, like a phone app's tab bar
 * order: panel ids, plus '|' (a divider) and '~' (a spacer that pushes the rest to the bottom).
 * A panel registered with desk: true sits in the column only; on the bottom bar it moves into More. */
export function mountShell(order) {
    rail = h('nav', { class: 'fr-rail', 'aria-label': 'FunReminder navigation' });
    order.forEach(id => {
        if (id === '|') { rail.appendChild(h('span', { class: 'fr-rail-sep', 'aria-hidden': 'true' })); return; }
        if (id === '~') { rail.appendChild(h('span', { class: 'fr-rail-gap', 'aria-hidden': 'true' })); return; }
        const p = panels.get(id);
        if (!p) return;
        // an entry with an action opens its own overlay instead of a panel
        rail.appendChild(h('button', {
            // the accessible name is the visible label; the longer title is the tooltip. An
            // aria-label of p.title made "Events" read as "Countdowns" and "Guide" as
            // "How it works" (WCAG 2.5.3, label in name).
            class: 'fr-rail-btn' + (p.desk ? ' fr-desk' : ''), type: 'button', dataset: { panel: id }, title: p.title,
            'aria-label': p.short || p.title, onclick: e => (p.action ? p.action(id, e.currentTarget) : current === id ? closePanel() : openPanel(id))
        }, iconEl(p.icon), h('span', { class: 'fr-rail-label' }, p.short || p.title)));
    });
    railAnchor = null;
    document.body.appendChild(rail);
    document.body.classList.add('fr-has-rail');

    scrim = h('div', { class: 'fr-scrim', onclick: closePanel });
    sheetTitle = h('h2', { class: 'fr-sheet-title', id: 'frSheetTitle', tabindex: '-1' });
    sheetBody = h('div', { class: 'fr-sheet-body' });
    sheet = h('section', { class: 'fr-sheet', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'frSheetTitle', 'aria-hidden': 'true' },
        h('header', { class: 'fr-sheet-head' }, sheetTitle,
            h('button', { class: 'fr-icon-btn', type: 'button', 'aria-label': 'Close', onclick: closePanel, html: icon('close') })),
        sheetBody);
    document.body.append(scrim, sheet);
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && current && !document.querySelector('dialog[open]')) closePanel();
    });
}

export function openPanel(id) {
    const p = panels.get(id);
    if (!p || !p.render) return;
    closePopover();
    if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
    if (!current) lastFocus = document.activeElement;
    current = id;
    sheet.dataset.panel = id;
    sheetTitle.textContent = p.title;
    sheetBody.replaceChildren();
    sheetBody.scrollTop = 0;
    cleanup = p.render(sheetBody) || null;
    document.body.classList.add('fr-sheet-open');
    sheet.setAttribute('aria-hidden', 'false');
    rail.querySelectorAll('.fr-rail-btn').forEach(b => b.classList.toggle('active', b.dataset.panel === id));
    rail.querySelectorAll('.fr-rail-btn').forEach(b => b.setAttribute('aria-pressed', b.dataset.panel === id ? 'true' : 'false'));
    // focus a text field if the panel starts with one; never a button, or the
    // first option in a picker looks selected
    requestAnimationFrame(() => {
        const f = sheetBody.querySelector('[autofocus], input[type="text"], input[type="search"], textarea');
        if (f && !matchMedia('(pointer: coarse)').matches) f.focus({ preventScroll: true });
        // no text field (Focus, Settings): land on the sheet's title, so Tab continues inside the
        // sheet instead of back down the rail
        else if (!f && document.activeElement?.closest?.('.fr-rail')) sheetTitle.focus({ preventScroll: true });
    });
}

export function closePanel() {
    if (!current) return;
    if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
    current = null;
    document.body.classList.remove('fr-sheet-open');
    sheet.setAttribute('aria-hidden', 'true');
    rail.querySelectorAll('.fr-rail-btn').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
    if (lastFocus && lastFocus.focus) try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
}

export function currentPanel() { return current; }

/* Kept for views.js: the rail no longer moves (it is always fixed on <body>), this only marks
 * "the chat is closed" on it for styling. */
export function dockRail(outside) {
    if (rail) rail.classList.toggle('floating', !!outside);
}
export function railButton(id) { return rail ? rail.querySelector('.fr-rail-btn[data-panel="' + id + '"]') : null; }

/* ---------- popovers (More menu, quick clock) ----------
 * One at a time. Placed next to the thing that opened it: to the right of a rail button, above the
 * bottom bar, or under the header clock. Esc, a click outside, or opening another one closes it. */
let pop = null, popAnchor = null, popCleanup = null, popClosers = null;
export function closePopover() {
    if (!pop) return;
    const anchor = popAnchor;
    if (popCleanup) { try { popCleanup(); } catch (e) {} popCleanup = null; }
    pop.remove(); pop = null; popAnchor = null;
    if (popClosers) { popClosers(); popClosers = null; }
    if (anchor) { anchor.setAttribute('aria-expanded', 'false'); anchor.classList.remove('active'); }
}
export function popoverOpenFor(anchor) { return !!pop && popAnchor === anchor; }
function placePopover() {
    if (!pop || !popAnchor) return;
    const r = popAnchor.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight, m = 10;
    const w = Math.min(pop.offsetWidth || 300, vw - 2 * m);
    const ph = pop.offsetHeight;
    let left, top;
    if (popAnchor.closest('.fr-rail') && vw >= 600) {           // side column: open to its right
        left = r.right + 12; top = r.top - 8;
    } else if (popAnchor.closest('.fr-rail')) {                // bottom bar: open above it
        left = vw - w - m; top = r.top - ph - 10;
    } else {                                                   // anything else (the header clock): below it
        left = r.right - w; top = r.bottom + 8;
    }
    left = Math.max(m, Math.min(left, vw - w - m));
    top = Math.max(m, Math.min(top, vh - ph - m));
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
}
/* build(body, close) fills the popover; may return a cleanup function */
export function openPopover(anchor, { label, build, cls = '' }) {
    if (popoverOpenFor(anchor)) { closePopover(); return; }
    closePopover();
    if (current) closePanel();
    popAnchor = anchor;
    pop = h('div', { class: 'fr-pop ' + cls, role: 'dialog', 'aria-label': label });
    document.body.appendChild(pop);
    popCleanup = build(pop, closePopover) || null;
    anchor.setAttribute('aria-expanded', 'true'); anchor.classList.add('active');
    placePopover();
    requestAnimationFrame(placePopover);
    const onDown = e => { if (pop && !pop.contains(e.target) && !anchor.contains(e.target)) closePopover(); };
    const onKey = e => { if (e.key === 'Escape') { const a = popAnchor; closePopover(); if (a && a.focus) a.focus(); } };
    const onResize = () => placePopover();
    setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
    document.addEventListener('keydown', onKey);
    addEventListener('resize', onResize);
    popClosers = () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey); removeEventListener('resize', onResize); };
    const first = pop.querySelector('button, a[href], select, input');
    if (first && !matchMedia('(pointer: coarse)').matches) first.focus({ preventScroll: true });
    return pop;
}
export function repositionPopover() { placePopover(); }

/* re-render the open panel (called when its data changes) */
export function refreshPanel(id) {
    if (current !== id) return;
    const keepScroll = sheetBody.scrollTop;
    const active = document.activeElement;
    if (active && sheetBody.contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName)) return; // don't wipe a form mid-typing
    if (cleanup) { try { cleanup(); } catch (e) {} }
    sheetBody.replaceChildren();
    cleanup = panels.get(id).render(sheetBody) || null;
    sheetBody.scrollTop = keepScroll;
}

/* small form helpers */
export function field(label, control, hint) {
    return h('label', { class: 'fr-field' }, h('span', { class: 'fr-field-label' }, label), control, hint ? h('span', { class: 'fr-hint' }, hint) : null);
}
export function select(options, value, onchange, attrs = {}) {
    const s = h('select', { class: 'fr-input', ...attrs, onchange: e => onchange(e.target.value) });
    options.forEach(([v, label]) => s.appendChild(h('option', { value: v, selected: String(v) === String(value) }, label)));
    return s;
}
export function toggle(label, checked, onchange, hint) {
    const input = h('input', { type: 'checkbox', role: 'switch', checked, onchange: e => onchange(e.target.checked) });
    return h('label', { class: 'fr-toggle' },
        h('span', { class: 'fr-toggle-text' }, h('span', null, label), hint ? h('span', { class: 'fr-hint' }, hint) : null),
        input, h('span', { class: 'fr-switch', 'aria-hidden': 'true' }));
}
export function section(title, ...kids) {
    return h('section', { class: 'fr-section' }, title ? h('h3', { class: 'fr-section-title' }, title) : null, ...kids);
}
/* replaceChildren that ignores null/false (DOM would print them as text) */
export function fill(el, ...kids) { el.replaceChildren(...kids.flat().filter(k => k != null && k !== false)); return el; }
export function empty(text) { return h('p', { class: 'fr-empty' }, text); }
