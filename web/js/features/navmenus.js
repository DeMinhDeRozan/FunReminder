/* The two small menus that hang off the navigation rail (2026-12-10).
 *
 *   More   things people open now and then: Progress (stats + streaks), and on the phone bar the
 *          rail entries that don't fit there (Events, Hide, Settings). Then a quiet "About" group
 *          with the outside links: the showcase page, the live status page and the GitHub repo.
 *   Clock  the two settings people actually change on the fly - where the clock is (time zone)
 *          and what it looks like (clock type) - plus 12/24h and seconds, without opening Settings.
 *          Also opened from the little place chip under the header clock.
 *
 * Every switch writes the same preference Settings writes, so the two always agree.
 */
import { store } from '../storage/localDataManager.js';
import { h, iconEl, openPopover, closePopover, openPanel, repositionPopover } from '../core/ui.js';
import { COMMON_ZONES, allZones, localZone, zonedDate } from './clock.js';
import { FACES, currentFace, setFace } from './clockface.js';

export const LINKS = [
    { id: 'showcase', label: 'Showcase', hint: 'What FunReminder is and how it is built', href: 'https://deminh.com/fr/', icon: 'showcase' },
    { id: 'status', label: 'Live status', hint: 'Is Roo awake? Uptime, latency, cost', href: 'https://deminh.com/fr/status', icon: 'pulse' },
    { id: 'github', label: 'GitHub', hint: 'DeMinhDeRozan/FunReminder', href: 'https://github.com/DeMinhDeRozan/FunReminder', icon: 'github' }
];

/* shortest readable place name for a zone: "Australia/Ho_Chi_Minh" -> "Ho Chi Minh" */
export function placeName(tz) {
    if (!tz || tz === 'local') tz = localZone();
    if (tz === 'UTC') return 'UTC';
    return tz.split('/').pop().replace(/_/g, ' ');
}

/* ------------------------------------------------------------------ More */
function menuItem(iconName, label, onClick, extra = {}) {
    return h('button', { class: 'fr-menu-item' + (extra.cls ? ' ' + extra.cls : ''), type: 'button', onclick: onClick },
        iconEl(iconName), h('span', null, label));
}

export function openMore(id, anchor) {
    openPopover(anchor, {
        label: 'More', cls: 'fr-pop-more',
        build(body, close) {
            const go = fn => () => { close(); fn(); };
            body.append(
                h('div', { class: 'fr-menu' },
                    menuItem('stats', 'Progress & streaks', go(() => openPanel('stats'))),
                    // on the bottom bar these three live here instead of in the bar
                    menuItem('events', 'Events', go(() => openPanel('events')), { cls: 'fr-mob' }),
                    menuItem('eye-off', 'Hide the app', go(() => window.FR && FR.openHideMode && FR.openHideMode()), { cls: 'fr-mob' }),
                    menuItem('settings', 'Settings', go(() => openPanel('settings')), { cls: 'fr-mob' }),
                    menuItem('info', 'Guide: how it works', go(() => window.FR && FR.startTour && FR.startTour({ from: 'more' })), { cls: 'fr-mob' })),
                h('div', { class: 'fr-menu-head' }, 'About FunReminder'),
                h('div', { class: 'fr-menu' }, ...LINKS.map(l =>
                    h('a', { class: 'fr-menu-item fr-menu-link', href: l.href, target: '_blank', rel: 'noopener', dataset: { link: l.id }, onclick: () => close() },
                        iconEl(l.icon),
                        h('span', { class: 'fr-menu-text' }, h('span', null, l.label), h('small', null, l.hint)),
                        iconEl('external', 'fr-menu-ext')))));
        }
    });
}

/* ------------------------------------------------------------------ Clock */
const QUICK_ZONES = ['Australia/Melbourne', 'Australia/Sydney', 'Australia/Brisbane', 'Australia/Perth',
    'Asia/Ho_Chi_Minh', 'Asia/Singapore', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'America/Los_Angeles'];

function timeIn(tz, h12) {
    const d = zonedDate(tz === 'local' ? localZone() : tz, Date.now());
    const m = String(d.getMinutes()).padStart(2, '0');
    return h12 ? (d.getHours() % 12 || 12) + ':' + m + (d.getHours() < 12 ? 'am' : 'pm') : String(d.getHours()).padStart(2, '0') + ':' + m;
}

function seg(options, value, onPick, label) {
    const wrap = h('div', { class: 'fr-qseg', role: 'radiogroup', 'aria-label': label });
    options.forEach(([v, text]) => wrap.appendChild(h('button', {
        type: 'button', role: 'radio', class: String(v) === String(value) ? 'on' : '',
        'aria-checked': String(v) === String(value) ? 'true' : 'false',
        onclick: e => {
            wrap.querySelectorAll('button').forEach(b => { b.classList.remove('on'); b.setAttribute('aria-checked', 'false'); });
            e.currentTarget.classList.add('on'); e.currentTarget.setAttribute('aria-checked', 'true');
            onPick(v);
        }
    }, text)));
    return wrap;
}

export function openQuickClock(id, anchor) {
    openPopover(anchor, {
        label: 'Clock and place', cls: 'fr-pop-clock',
        build(body, close) {
            const tz = store.getPreference('clock.timezone');
            const h12 = store.getPreference('clock.format') === '12';
            const now = h('div', { class: 'fr-q-now' });
            const paintNow = () => {
                const z = store.getPreference('clock.timezone');
                now.replaceChildren(h('b', null, timeIn(z, store.getPreference('clock.format') === '12')),
                    h('span', null, placeName(z) + (z === 'local' ? ' (this device)' : '')));
            };
            paintNow();

            // places: a row of chips for the usual suspects, and every zone in the select
            const chips = h('div', { class: 'fr-q-chips', role: 'radiogroup', 'aria-label': 'Place' });
            const pickZone = z => {
                store.setPreference('clock.timezone', z);
                chips.querySelectorAll('button').forEach(b => {
                    const on = b.dataset.tz === z; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false');
                });
                sel.value = z;
                paintNow();
            };
            ['local', ...QUICK_ZONES].forEach(z => chips.appendChild(h('button', {
                type: 'button', role: 'radio', class: 'fr-q-chip' + (z === tz ? ' on' : ''), dataset: { tz: z },
                'aria-checked': z === tz ? 'true' : 'false', title: z === 'local' ? 'Follow this device (' + localZone() + ')' : z,
                onclick: () => pickZone(z)
            }, z === 'local' ? 'My device' : placeName(z))));
            const zones = allZones();
            const sel = h('select', { class: 'fr-input fr-q-select', 'aria-label': 'Any other time zone', onchange: e => e.target.value && pickZone(e.target.value) });
            [['local', 'This device (' + localZone().replace(/_/g, ' ') + ')'], ...COMMON_ZONES.map(z => [z, z.replace(/_/g, ' ')]),
                ...zones.filter(z => !COMMON_ZONES.includes(z)).map(z => [z, z.replace(/_/g, ' ')])]
                .forEach(([v, t]) => sel.appendChild(h('option', { value: v, selected: v === tz }, t)));

            const faces = h('div', { class: 'fr-q-faces', role: 'radiogroup', 'aria-label': 'Clock type' });
            FACES.forEach(f => faces.appendChild(h('button', {
                type: 'button', role: 'radio', class: f.id === currentFace() ? 'on' : '', dataset: { frFace: f.id },
                'aria-checked': f.id === currentFace() ? 'true' : 'false', title: f.blurb,
                onclick: e => {
                    setFace(f.id);
                    faces.querySelectorAll('button').forEach(b => { const on = b === e.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
                }
            }, f.name)));

            body.append(
                h('div', { class: 'fr-q-head' }, now),
                h('div', { class: 'fr-q-label' }, iconEl('globe'), 'Place'),
                chips, sel,
                h('div', { class: 'fr-q-label' }, iconEl('clock'), 'Clock type'),
                faces,
                h('div', { class: 'fr-q-row' },
                    seg([['24', '24h'], ['12', '12h']], store.getPreference('clock.format'), v => { store.setPreference('clock.format', v); paintNow(); }, 'Hour format'),
                    seg([[true, 'Seconds'], [false, 'No seconds']], store.getPreference('clock.seconds'), v => store.setPreference('clock.seconds', v === true || v === 'true'), 'Seconds')),
                h('div', { class: 'fr-q-foot' },
                    h('button', { class: 'fr-link', type: 'button', onclick: () => { close(); window.FR && FR.openClockMode && FR.openClockMode(); } }, 'Full-screen clock'),
                    h('button', { class: 'fr-link', type: 'button', onclick: () => { close(); openPanel('settings'); } }, 'All clock settings')));
            const t = setInterval(paintNow, 15000);
            requestAnimationFrame(repositionPopover);
            return () => clearInterval(t);
        }
    });
}

/* ------------------------------------------------------------------ the chip under the header clock */
export function mountZoneChip() {
    const block = document.querySelector('.wrapper .clock-block');
    if (!block || block.querySelector('.fr-zone-chip')) return;
    const chip = h('button', { class: 'fr-zone-chip', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
        onclick: e => openQuickClock('clock', e.currentTarget) });
    const paint = () => {
        const z = store.getPreference('clock.timezone');
        chip.replaceChildren(iconEl('globe'), h('span', null, placeName(z)));
        chip.title = 'Showing ' + placeName(z) + ' time. Change place or clock';
        chip.setAttribute('aria-label', chip.title);
    };
    paint();
    block.appendChild(chip);
    store.addEventListener('pref', e => { if (e.detail.key === 'clock.timezone' || e.detail.key === '*') paint(); });
}
