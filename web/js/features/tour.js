/* First-look coach marks, one control at a time (2026-12-10; replaces the 15-step card tour and
 * the everything-at-once sheet from earlier the same day).
 *
 * The page goes dark. One control at a time sits in a soft pool of light, with a short line (<= 6 words)
 * and a hand-drawn curved arrow from the line to the control. Under the line: "2/6", Skip, Next
 * ("Got it" on the last one). Right arrow / Enter / a tap on the dark = next, Left = back, Esc = skip.
 * Clicking the lit control ends the tour and does what the control does ("Shoot a hoop to set it" ->
 * click -> basketball mode). Steps whose control isn't on screen are left out (phones show fewer).
 *
 * The note is placed at run time: it tries spots round its control (preferred side first, close in
 * before far out) and takes the first on screen that doesn't cover the control. The arrow comes in from
 * the side when the note sits beside the control, otherwise from above/below, and lands on the middle
 * third of the facing edge (never a corner, never the next rail button).
 *
 *   - Shown once, by itself, after the page settles ('tour.seen'). The Guide (i) button in the rail,
 *     More > Guide on the phone bar, and "?" on the keyboard bring it back.
 *   - Never starts by itself under an automated browser (navigator.webdriver) unless the address has
 *     ?tour=1, so the other test suites aren't covered by it.
 */
import { store } from '../storage/localDataManager.js';
import { h, closePanel, closePopover } from '../core/ui.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const MARKS = [
    { id: 'input', sel: '.wrapper .input-bar', text: 'Type it: "call mum at 6pm"', prefer: 'up' },
    { id: 'hoop', sel: '#hoopBtn', text: 'Shoot a hoop to set it', prefer: 'down' },
    { id: 'clock', sel: '.fr-rail-btn[data-panel="clock"]', text: 'Change city & clock', prefer: 'right' },
    { id: 'more', sel: '.fr-rail-btn[data-panel="more"]', text: 'Stats & links', mobileText: 'Stats, links & this guide', prefer: 'right' },
    { id: 'login', sel: '#profileWidget:not(.hidden) .profile-avatar-btn', text: 'Log in for more reminders', prefer: 'left' },
    { id: 'help', sel: '.fr-rail-btn[data-panel="help"]', text: 'See this again', prefer: 'right' }
];
const HOLE_PAD = 7, EDGE = 12;

let open = null;   // { root, svg, steps, i, note, marks, onKey, onResize, lastFocus }

const reduced = () => !!(window.FR && FR.reducedMotion && FR.reducedMotion());
function shown(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    return getComputedStyle(el).visibility !== 'hidden';
}
const grow = (r, p) => ({ l: r.l - p, t: r.t - p, r: r.r + p, b: r.b + p });
const hits = (a, b) => !(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t);
const svgEl = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

export function tourOpen() { return !!open; }

export function startTour({ from = 'manual' } = {}) {
    if (open) return;
    closePopover(); closePanel();
    if (window.FR && FR.closeHideMode) FR.closeHideMode();
    const steps = MARKS.map(m => ({ ...m, el: document.querySelector(m.sel) })).filter(m => shown(m.el));
    if (!steps.length) return;
    const root = h('div', { class: 'fr-coach' + (reduced() ? ' still' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Quick look' });
    const svg = svgEl('svg', { class: 'fr-coach-svg', 'aria-hidden': 'true' });
    root.append(svg);
    document.body.appendChild(root);
    document.body.classList.add('fr-tour-on');
    open = { root, svg, steps, i: 0, note: null, marks: [], from, lastFocus: document.activeElement };

    root.addEventListener('click', e => {
        if (!open || e.target.closest('.fr-coach-note')) return;
        const m = open.marks[0];
        if (m && e.clientX >= m.hole.l && e.clientX <= m.hole.r && e.clientY >= m.hole.t && e.clientY <= m.hole.b) {
            endTour('used:' + m.id);                       // the lit control: close and use it
            setTimeout(() => {
                if (m.id === 'input') { const i = document.getElementById('userInput'); if (i) i.focus(); }
                else m.el.click();
            }, 0);
            return;
        }
        go(1);                                             // anywhere on the dark: next
    });
    open.onKey = e => {
        if (!open) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endTour('skip'); }
        else if (e.key === 'ArrowRight' || (e.key === 'Enter' && !['BUTTON', 'A'].includes(e.target.tagName))) { e.preventDefault(); e.stopPropagation(); go(1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); }
        else if (e.key === 'Tab') {                        // keep focus on the note's buttons
            const f = open.note ? [...open.note.querySelectorAll('button')] : [];
            if (!f.length) return;
            e.preventDefault();
            const k = f.indexOf(document.activeElement);
            f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
        }
    };
    let raf = 0;
    open.onResize = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(layout); };
    document.addEventListener('keydown', open.onKey, true);
    addEventListener('resize', open.onResize);
    layout();
    document.dispatchEvent(new CustomEvent('fr:tour-start', { detail: { from } }));
}

function go(d) {
    if (!open) return;
    const n = open.i + d;
    if (n < 0) return;
    if (n >= open.steps.length) { endTour('done'); return; }
    open.i = n;
    layout();
}

export function endTour(how = 'skip') {
    if (!open) return;
    const o = open; open = null;
    store.setPreference('tour.seen', true);
    document.removeEventListener('keydown', o.onKey, true);
    removeEventListener('resize', o.onResize);
    document.body.classList.remove('fr-tour-on');
    o.root.classList.add('out');
    setTimeout(() => o.root.remove(), reduced() ? 0 : 220);
    if (!how.startsWith('used:')) {
        try { if (o.lastFocus && o.lastFocus.focus && !matchMedia('(pointer: coarse)').matches) o.lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    document.body.dataset.frTour = how;                   // for tests and curious devs
    window.dispatchEvent(new CustomEvent('fr:tour-end', { detail: { how } }));
}

/* where a label could sit around its control, preferred side first, close in before far out */
function spots(t, w, hgt, prefer) {
    const cx = (t.l + t.r) / 2, cy = (t.t + t.b) / 2, out = [];
    const sides = [prefer, 'down', 'up', 'right', 'left'].filter((s, i, a) => s && a.indexOf(s) === i);
    for (const d of [56, 88, 124]) for (const side of sides) for (const shift of [0, 1, -1]) {
        let x, y;
        if (side === 'up' || side === 'down') {
            x = cx - w / 2 + 50 + shift * (w * 0.45 + 30);      // a little off to the side, so the arrow curves
            y = side === 'up' ? t.t - d - hgt : t.b + d;
        } else {
            y = cy - hgt / 2 + 18 + shift * (hgt + 24);
            x = side === 'left' ? t.l - d - w : t.r + d;
        }
        out.push({ l: x, t: y, r: x + w, b: y + hgt, side });
    }
    return out;
}

function layout() {
    if (!open) return;
    const { svg, root } = open;
    if (open.note) open.note.remove();
    open.note = null; open.marks = [];
    svg.replaceChildren();
    const vw = innerWidth, vh = innerHeight;
    svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    svg.setAttribute('width', vw); svg.setAttribute('height', vh);

    const m = open.steps[open.i];
    if (!shown(m.el)) {                                    // went away (resize, chat closed): drop the step
        open.steps.splice(open.i, 1);
        if (!open.steps.length) { endTour('skip'); return; }
        if (open.i >= open.steps.length) open.i = open.steps.length - 1;
        layout();
        return;
    }
    const r = m.el.getBoundingClientRect();
    m.hole = { l: r.left - HOLE_PAD, t: r.top - HOLE_PAD, r: r.right + HOLE_PAD, b: r.bottom + HOLE_PAD };
    m.radius = Math.min((parseFloat(getComputedStyle(m.el).borderTopLeftRadius) || 10) + HOLE_PAD, 30);

    const n = open.steps.length, last = open.i === n - 1;
    const text = (matchMedia('(max-width: 599px)').matches && m.mobileText) || m.text;
    const next = h('button', { class: 'fr-coach-next', type: 'button', onclick: () => go(1) }, last ? 'Got it' : 'Next');
    const note = h('div', { class: 'fr-coach-note', dataset: { mark: m.id } },
        h('div', { class: 'fr-coach-label', id: 'frCoachText', 'aria-live': 'polite' }, text),
        h('div', { class: 'fr-coach-ctrl' },
            h('span', { class: 'fr-coach-count' }, (open.i + 1) + '/' + n),
            last ? null : h('button', { class: 'fr-coach-skip', type: 'button', onclick: () => endTour('skip') }, 'Skip'),
            next));
    root.appendChild(note);
    root.setAttribute('aria-describedby', 'frCoachText');
    const w = note.offsetWidth, hgt = note.offsetHeight;
    const blocked = grow(m.hole, 6);
    let box = spots(m.hole, w, hgt, m.prefer).find(b =>
        b.l >= EDGE && b.t >= EDGE && b.r <= vw - EDGE && b.b <= vh - EDGE && !hits(b, blocked));
    if (!box) {                                            // tiny screen: centre it, arrow still points
        const x = (vw - w) / 2, y = m.hole.t > vh / 2 ? EDGE + 40 : vh - hgt - EDGE - 40;
        box = { l: x, t: y, r: x + w, b: y + hgt };
    }
    note.style.left = Math.round(box.l) + 'px'; note.style.top = Math.round(box.t) + 'px';
    m.box = box;
    open.note = note; open.marks = [m];
    draw();
    next.focus({ preventScroll: true });
}

/* the dark sheet with a soft pool of light round each mark and a clear hole for its control,
 * then one curved arrow per mark from its label to its control */
function draw() {
    const { svg, marks } = open;
    const vw = innerWidth, vh = innerHeight;
    const defs = svgEl('defs', {});
    const blur = svgEl('filter', { id: 'frCoachSoft', x: '-50%', y: '-50%', width: '200%', height: '200%' });
    blur.appendChild(svgEl('feGaussianBlur', { stdDeviation: 16 }));
    const head = svgEl('marker', { id: 'frCoachHead', viewBox: '0 0 12 12', refX: 9, refY: 6, markerWidth: 12, markerHeight: 12, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' });
    head.appendChild(svgEl('path', { d: 'M2 1.5 L10 6 L2 10.5', fill: 'none', stroke: '#F3ECD8', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const mask = svgEl('mask', { id: 'frCoachMask', maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: vw, height: vh });
    mask.appendChild(svgEl('rect', { x: 0, y: 0, width: vw, height: vh, fill: '#fff' }));
    marks.forEach(m => mask.appendChild(svgEl('rect', { x: m.hole.l, y: m.hole.t, width: m.hole.r - m.hole.l, height: m.hole.b - m.hole.t, rx: m.radius, fill: '#000' })));
    defs.append(blur, head, mask);
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', { class: 'fr-coach-dim', x: 0, y: 0, width: vw, height: vh, mask: 'url(#frCoachMask)' }));
    // the pool: a faint, soft-edged wash of light over the control + its line (the page stays dark under
    // it, so the words never sit on top of busy UI)
    marks.forEach(m => {
        const u = { l: Math.min(m.hole.l, m.box.l), t: Math.min(m.hole.t, m.box.t), r: Math.max(m.hole.r, m.box.r), b: Math.max(m.hole.b, m.box.b) };
        svg.appendChild(svgEl('rect', { class: 'fr-coach-pool', x: u.l - 24, y: u.t - 20, width: u.r - u.l + 48, height: u.b - u.t + 40, rx: 36, filter: 'url(#frCoachSoft)', mask: 'url(#frCoachMask)' }));
    });

    marks.forEach((m, i) => {
        svg.appendChild(svgEl('rect', { class: 'fr-coach-ring', x: m.hole.l, y: m.hole.t, width: m.hole.r - m.hole.l, height: m.hole.b - m.hole.t, rx: m.radius }));
        const path = svgEl('path', { class: 'fr-coach-arrow', d: arrowPath(m.box, m.hole), 'marker-end': 'url(#frCoachHead)', 'data-mark': m.id });
        svg.appendChild(path);
        const len = path.getTotalLength ? Math.ceil(path.getTotalLength()) : 200;
        path.style.setProperty('--len', len);
        path.style.setProperty('--i', i);
    });
}

/* from the label's edge facing the control, a curve that bows to one side and lands just off the control */
function arrowPath(b, t) {
    const lc = { x: (b.l + b.r) / 2, y: (b.t + b.b) / 2 }, tc = { x: (t.l + t.r) / 2, y: (t.t + t.b) / 2 };
    const dx = tc.x - lc.x, dy = tc.y - lc.y;
    let s;
    // beside the control (no horizontal overlap) -> come in from the side; otherwise from above/below.
    // Rail buttons are stacked tight, so landing on their top/bottom edge would look like the neighbour.
    const vertical = !(b.l >= t.r || b.r <= t.l);
    if (vertical) s = { x: Math.max(b.l + 14, Math.min(b.r - 14, lc.x + dx * .3)), y: dy < 0 ? b.t - 6 : b.b + 6 };
    else s = { x: dx < 0 ? b.l - 8 : b.r + 8, y: lc.y };
    // aim for the middle third of the control's facing edge, so a diagonal never lands on a corner
    const ix = Math.max(8, (t.r - t.l) * .32), iy = Math.max(6, (t.b - t.t) * .32);
    const e = { x: Math.max(t.l + ix, Math.min(t.r - ix, s.x)), y: Math.max(t.t + iy, Math.min(t.b - iy, s.y)) };
    if (vertical) e.y = dy < 0 ? t.b + 7 : t.t - 7;            // land on the near edge, not inside
    else e.x = dx < 0 ? t.r + 7 : t.l - 7;
    const mx = (s.x + e.x) / 2, my = (s.y + e.y) / 2, len = Math.hypot(e.x - s.x, e.y - s.y) || 1;
    const bow = Math.min(60, len * .35) * (dx * dy >= 0 ? 1 : -1);
    const cx = mx - (e.y - s.y) / len * bow, cy = my + (e.x - s.x) / len * bow;
    return `M${s.x.toFixed(1)} ${s.y.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${e.x.toFixed(1)} ${e.y.toFixed(1)}`;
}

/* boot: once, by itself, after the page settles */
export function initTour() {
    window.FR = window.FR || {};
    FR.startTour = startTour; FR.endTour = endTour; FR.tourOpen = tourOpen;
    addEventListener('keydown', e => {
        if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || open) return;
        const a = document.activeElement;
        if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
        if (document.body.classList.contains('fr-cm-on') || document.querySelector('dialog[open]')) return;
        e.preventDefault();
        startTour({ from: 'key' });
    });
    if (store.getPreference('tour.seen')) return;
    const forced = /[?&]tour=1\b/.test(location.search);
    if (navigator.webdriver && !forced) return;
    const go = () => {
        if (document.hidden) {
            document.addEventListener('visibilitychange', function once() {
                if (document.hidden) return;
                document.removeEventListener('visibilitychange', once); setTimeout(go, 600);
            });
            return;
        }
        const b = document.body.classList;
        if (b.contains('fr-cm-on') || b.contains('fr-hide-on') || b.contains('fr-focus-on') || b.contains('fr-sheet-open')) return;
        startTour({ from: 'first-look' });
    };
    setTimeout(go, 1000);
}
