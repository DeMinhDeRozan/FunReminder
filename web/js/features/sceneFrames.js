/* The live HTML backgrounds in web/ASCII/.
 *
 * Each one is a whole self-contained page (a Three.js / WebGL city at night, or a canvas
 * drawn in ASCII) built to sit behind a website. Rather than pulling their code apart,
 * scenes.js shows the chosen one in an <iframe class="fr-photo fr-frame"> that covers the
 * viewport exactly like the GIFs and the video do. The frame takes no pointer input
 * (pointer-events: none), so the chat underneath it works as normal.
 *
 * Weight rules (all enforced in scenes.js, not here):
 *   - only the chosen one is ever in the DOM, so only that page (and, for the two WebGL
 *     ones, Three.js from cdn.jsdelivr.net) is fetched; removing the frame frees its GPU context
 *   - the picker card and reduced motion both get the still in ASCII/thumbs/, so opening the
 *     picker loads no page and no Three.js at all
 *   - the page stops drawing by itself while the tab is hidden (its own visibilitychange);
 *     scenes.js also calls its pause()/resume() around Clock mode, which covers it in black
 *   - if the page never comes up (Three.js blocked, no WebGL), the still replaces it
 *
 * Every page exposes a small global with pause() and resume(); `api` names it.
 * Sydney Harbour has a morning and a night sky: it follows the app's clock (timezone included),
 * morning from 6:00 to 17:59, and switches in place once a minute without reloading.
 *
 * To add another: drop the page in web/ASCII/, make a still (tools/frame_thumbs.py), add a row.
 */
const DIR = 'ASCII/';

/* the hour the header clock shows, so a chosen timezone lights the right sky */
function hourNow(now) {
    const d = now || ((window.FR && FR.clock) ? FR.clock.zoned(new Date()) : new Date());
    return d.getHours();
}
export function sydneyMode(now) { const h = hourNow(now); return h >= 6 && h < 18 ? 'morning' : 'night'; }

/* keep an embedded Sydney page on the right sky; a no-op for a picker card (no frame in it) */
function sydneyTick(root, now) {
    const f = root && root.querySelector('iframe.fr-frame');
    if (!f) return;
    const mode = sydneyMode(now);
    let cur = f.dataset.mode;
    if (!cur) try { cur = new URL(f.src, location.href).searchParams.get('mode'); } catch (e) {}
    if (cur === mode) return;
    try {
        const api = f.contentWindow && f.contentWindow.SydneyOpera;
        if (api) { api.setMode(mode); f.dataset.mode = mode; }
    } catch (e) {}
}

/*  id, name, blurb, file, still, ambient bed, page global  */
const FILES = [
    ['bg-frame-paris', 'Paris after dark', 'The Eiffel Tower over the Seine, live', 'eiffel.html', 'eiffel.png', 'brown', 'ParisNight'],
    ['bg-frame-dubai', 'Dubai after dark', 'Burj Khalifa lit up, fountains below, live', 'burj-khalifa-architectural-lighting.html', 'burj-khalifa.png', 'brown', 'DubaiNight'],
    ['bg-frame-sydney', 'Sydney Harbour', 'The Opera House in ASCII, morning or night by the clock', 'sydney-opera-ascii.html', 'sydney-opera.png', 'ocean', 'SydneyOpera'],
];

export const FRAME_SCENES = FILES.map(([id, name, blurb, file, poster, ambient, api]) => {
    const s = { id, name, blurb, ambient, tone: 'dark', api, frame: DIR + file, poster: DIR + 'thumbs/' + poster };
    if (id === 'bg-frame-sydney') {
        s.tone = 'auto';
        // the sky is in the URL so the page starts on the right one, with its own buttons hidden
        s.frameSrc = () => `${s.frame}?mode=${sydneyMode()}&controls=0`;
        s.tick = sydneyTick;
    }
    return s;
});
