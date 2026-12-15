/* FunReminder Basketball V2 · immersive/rooPeek.js (Phase 18). Roo peeks into the 3D screen after his prank.
 *
 * The same Roo as the site's cameos (cameos/roo-head.webp in the cameo rig's head box, the rig's eyes, lids and brows,
 * drawn the same way), peeking up from the bottom-right corner with a mischievous look: one brow up, eyes to the side,
 * a small bounce, a head tilt and a blink, and a speech bubble that pops in with exactly "~Have funnnn~". DOM only;
 * no game logic. show() / hide() / dispose(). Reduced motion: a plain fade, no bounce, tilt or pop.
 */
const HEAD_IMG = new URL('../../../cameos/roo-head.webp', import.meta.url).href;
const CSS = `
.roo-peek{position:absolute;right:18px;bottom:0;width:170px;height:190px;pointer-events:none;z-index:7;overflow:visible}
.roo-peek[hidden]{display:none}
.roo-peek .rp-body{position:absolute;left:0;right:0;bottom:-6px;height:172px;transform:translateY(110%);transition:transform .42s cubic-bezier(.2,1.4,.4,1)}
.roo-peek.in .rp-body{transform:translateY(0)}
.roo-peek.in .rp-head{animation:rpTilt 1.6s ease-in-out .35s infinite alternate}
.roo-peek.in .rp-bounce{animation:rpBounce .9s ease-in-out .45s infinite}
.roo-peek .rp-lid{transform:scaleY(0);transform-box:fill-box;transform-origin:50% 0}
.roo-peek.in .rp-lid{animation:rpBlink 2.6s linear .9s infinite}
.roo-peek .rp-bubble{position:absolute;right:120px;bottom:128px;white-space:nowrap;background:#fff;color:#2b1a0f;border:2px solid #2e231c;border-radius:18px;
  padding:7px 14px;font:700 17px/1.1 "Comic Sans MS","Chalkboard SE",system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.35);transform:scale(0);transform-origin:90% 100%}
.roo-peek .rp-bubble::after{content:"";position:absolute;right:16px;bottom:-11px;border:10px solid transparent;border-top-color:#2e231c;border-bottom:0}
.roo-peek.in .rp-bubble{animation:rpPop .45s cubic-bezier(.2,1.6,.4,1) .3s forwards}
.roo-peek.out .rp-body{transform:translateY(115%);transition:transform .3s ease-in}
.roo-peek.out .rp-bubble{transform:scale(0);transition:transform .15s ease-in}
.roo-peek.still .rp-body{transition:opacity .25s;transform:none;opacity:0}
.roo-peek.still.in .rp-body{opacity:1}
.roo-peek.still .rp-head,.roo-peek.still .rp-bounce,.roo-peek.still .rp-lid{animation:none!important}
.roo-peek.still .rp-bubble{animation:none!important;transform:scale(0);transition:transform .2s}
.roo-peek.still.in .rp-bubble{transform:scale(1)}
.roo-peek.still.out .rp-body{opacity:0}
@keyframes rpTilt{0%{transform:rotate(-7deg)}100%{transform:rotate(6deg)}}
@keyframes rpBounce{0%,100%{transform:translateY(0)}45%{transform:translateY(-9px)}60%{transform:translateY(-6px)}}
@keyframes rpBlink{0%,86%,100%{transform:scaleY(0)}90%,94%{transform:scaleY(1)}}
@keyframes rpPop{0%{transform:scale(0)}70%{transform:scale(1.12)}100%{transform:scale(1)}}
`;
function eye(side, x, y) {
    return `<g transform="translate(${x},${y})"><ellipse rx="16" ry="12.5" fill="#8E7562"/>` +
        `<clipPath id="rpEye${side}"><ellipse rx="11.5" ry="9.5"/></clipPath><g clip-path="url(#rpEye${side})">` +
        `<ellipse rx="11.5" ry="9.5" fill="#F5F0E4"/><g transform="translate(5,1)"><circle r="4.8" fill="#1B1410"/><circle cx="-1.6" cy="-1.8" r="1.5" fill="#fff"/></g>` +
        `<rect class="rp-lid" x="-14" y="-12" width="28" height="22" fill="#86705E"/></g>` +
        `<ellipse rx="11.5" ry="9.5" fill="none" stroke="#2E231C" stroke-width="1.4"/></g>`;
}
const SVG = `<svg viewBox="-95 -150 190 170" width="170" height="152" aria-hidden="true">
<g class="rp-bounce"><g class="rp-head" style="transform-box:fill-box;transform-origin:50% 100%">
<path d="M-64,26 C-62,2 -40,-4 -26,-12 C-14,-18 14,-18 26,-12 C40,-4 62,2 64,26 Z" fill="#937963" stroke="#2E231C" stroke-width="2"/>
<ellipse cx="0" cy="18" rx="24" ry="20" fill="#C9AE93"/>
<image href="${HEAD_IMG}" x="-76.4" y="-140.6" width="150" height="148.6"/>
${eye('L', -18, -74)}${eye('R', 19, -75)}
<path d="M-31,-93 C-24,-104 -12,-105 -5,-99" fill="none" stroke="#1E1612" stroke-width="5.5" stroke-linecap="round"/>
<path d="M6,-92 C13,-90 24,-89 32,-94" fill="none" stroke="#1E1612" stroke-width="5.5" stroke-linecap="round"/>
</g></g></svg>`;

export function createRooPeek(host, opts = {}) {
    if (!document.getElementById('roo-peek-style')) { const st = document.createElement('style'); st.id = 'roo-peek-style'; st.textContent = CSS; document.head.appendChild(st); }
    const el = document.createElement('div');
    el.className = 'roo-peek'; el.hidden = true; el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `<div class="rp-body">${SVG}</div><div class="rp-bubble">~Have funnnn~</div>`;
    const bubble = el.querySelector('.rp-bubble');
    let outTimer = 0, shown = false;
    const reduced = () => !!(opts.reduced && opts.reduced());
    function attach() { if (el.parentNode !== host) host.appendChild(el); }
    return {
        el, bubble,
        get visible() { return shown; },
        show() {
            attach(); clearTimeout(outTimer);
            el.classList.toggle('still', reduced()); el.classList.remove('out', 'in');
            el.hidden = false; void el.offsetWidth;            // restart the animations from the first frame
            el.classList.add('in'); shown = true;
        },
        /** slide away (instant: no transition, e.g. the court is closing) */
        hide(instant) {
            clearTimeout(outTimer);
            if (!shown && el.hidden) return;
            shown = false;
            if (instant) { el.classList.remove('in', 'out'); el.hidden = true; return; }
            el.classList.add('out'); el.classList.remove('in');
            outTimer = setTimeout(() => { el.hidden = true; el.classList.remove('out'); }, 340);
        },
        dispose() { clearTimeout(outTimer); shown = false; if (el.parentNode) el.parentNode.removeChild(el); }
    };
}
