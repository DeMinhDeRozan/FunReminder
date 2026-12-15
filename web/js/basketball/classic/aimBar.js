/* FunReminder Basketball V2 · classic/aimBar.js (Phase 13). The aim bar for both renderers.
 *
 * Shown only while a pull is active, next to the power meter (which shows POWER; this bar shows DIRECTION):
 * a horizontal bar with a centre line, a marker for how far the launch points off the line to the make, and, when
 * aim correction can act on this pull, a marked band around the centre plus the words "assist range". The side is
 * written in words and arrows as well (never colour alone). Immersive: left/right as the shooter faces the rim.
 * Classic (a side view, no left/right): flatter / steeper than the solved arc.
 * The numbers come from aim.js aimReadout() (the same launch and the same correction call the release uses); no physics here.
 */

const CSS = `
.hoop-aim{position:absolute;z-index:3;pointer-events:none;display:flex;flex-direction:column;gap:3px;padding:5px 8px 6px;border-radius:10px;
  background:rgba(8,10,14,.72);border:1px solid rgba(255,255,255,.12);color:#eef1f4;font:600 11px/1.15 system-ui,-apple-system,"Segoe UI",sans-serif;
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);width:clamp(120px,30%,210px);box-sizing:border-box}
.hoop-aim[hidden]{display:none}
.hoop-aim-bar{position:relative;height:12px;border-radius:6px;background:rgba(255,255,255,.12);overflow:hidden}
.hoop-aim-zone{position:absolute;top:0;bottom:0;background:repeating-linear-gradient(45deg,rgba(120,220,150,.55) 0 4px,rgba(120,220,150,.25) 4px 8px)}
.hoop-aim-zone[hidden]{display:none}
.hoop-aim-mid{position:absolute;left:50%;top:-1px;bottom:-1px;width:2px;margin-left:-1px;background:#fff}
.hoop-aim-mark{position:absolute;top:1px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:#ff7a2f;box-shadow:0 0 0 2px #0b0d10}
.hoop-aim-ends{display:flex;justify-content:space-between;font-size:9.5px;font-weight:500;color:#aab3bd}
.hoop-aim-txt{white-space:nowrap}
.hoop-aim.zone .hoop-aim-txt::after{content:" · assist range"}
.hoop-aim-3d{right:66px;bottom:12px}
.hoop-aim-2d{right:8px;bottom:46px}
`;
function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('hoop-aim-style')) return;
    const s = document.createElement('style'); s.id = 'hoop-aim-style'; s.textContent = CSS; document.head.appendChild(s);
}

/**
 * @param {HTMLElement} stage the positioned parent
 * @param {{ placement?: '3d'|'2d' }} [o]
 */
export function createAimBar(stage, { placement = '3d' } = {}) {
    injectCss();
    const flat = placement === '2d';
    const el = document.createElement('div');
    el.className = 'hoop-aim hoop-aim-' + (flat ? '2d' : '3d');
    el.setAttribute('role', 'meter');
    el.setAttribute('aria-label', flat ? 'Shot angle against the line to the make' : 'Aim left or right of the line to the make');
    el.setAttribute('aria-valuemin', '-100'); el.setAttribute('aria-valuemax', '100'); el.setAttribute('aria-valuenow', '0');
    el.innerHTML = '<span class="hoop-aim-txt">Aim</span><span class="hoop-aim-bar"><i class="hoop-aim-zone" hidden></i><b class="hoop-aim-mid"></b><i class="hoop-aim-mark"></i></span>'
        + '<span class="hoop-aim-ends"><span>' + (flat ? '◀ flatter' : '◀ left') + '</span><span>' + (flat ? 'steeper ▶' : 'right ▶') + '</span></span>';
    el.hidden = true;
    const txt = el.querySelector('.hoop-aim-txt'), mark = el.querySelector('.hoop-aim-mark'), zone = el.querySelector('.hoop-aim-zone');
    let shown = false, last = '';
    const attach = () => { if (el.parentNode !== stage) stage.appendChild(el); };
    /**
     * @param {{ errDeg: number, rangeDeg: number, zoneDeg?: number|null, inZone?: boolean }} a
     *  errDeg: + = right (3D) / steeper (Classic); rangeDeg: the bar's half width; zoneDeg: correction band or null (off)
     */
    function show(a) {
        if (!a || !Number.isFinite(a.errDeg)) return hide();
        attach();
        const r = a.rangeDeg > 0 ? a.rangeDeg : 10, f = Math.max(-1, Math.min(1, a.errDeg / r));
        const abs = Math.abs(a.errDeg);
        const side = abs < 0.25 ? 'on line' : abs.toFixed(1) + '° ' + (a.errDeg > 0 ? (flat ? 'steeper' : 'right') : (flat ? 'flatter' : 'left'));
        const key = f.toFixed(3) + '|' + side + '|' + a.zoneDeg + '|' + !!a.inZone;
        if (key !== last) {
            mark.style.left = ((f + 1) * 50).toFixed(1) + '%';
            txt.textContent = (abs < 0.25 ? '● ' : a.errDeg > 0 ? '▶ ' : '◀ ') + 'Aim ' + side;
            const z = Number.isFinite(a.zoneDeg) && a.zoneDeg > 0 ? Math.min(1, a.zoneDeg / r) : 0;
            zone.hidden = !z; if (z) { zone.style.left = ((1 - z) * 50).toFixed(1) + '%'; zone.style.width = (z * 100).toFixed(1) + '%'; }
            el.classList.toggle('zone', !!a.inZone);
            el.setAttribute('aria-valuenow', String(Math.round(f * 100)));
            el.setAttribute('aria-valuetext', txt.textContent + (a.inZone ? ', assist range' : ''));
            last = key;
        }
        if (!shown) { el.hidden = false; shown = true; }
    }
    function hide() { if (!shown) return; el.hidden = true; shown = false; }
    function dispose() { hide(); if (el.parentNode) el.parentNode.removeChild(el); }
    return Object.freeze({ show, hide, dispose, el, get visible() { return shown; } });
}
