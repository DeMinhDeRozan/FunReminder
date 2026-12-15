/* FunReminder Basketball V2 · classic/powerMeter.js (Phase 10). One live power meter for both renderers.
 *
 * A small DOM overlay on the stage, shown ONLY while a pull is active. Immersive: a vertical meter on the LEFT edge
 * (its Arc control owns the right edge, the ball and hoop are centred). Classic: a horizontal meter in the
 * bottom-RIGHT corner, under the hoop (its ball sits left and is pulled further left/down, the preview arcs above). Its fill is launchPower().fraction: the ACTUAL launch speed after
 * the nonlinear pull mapping, so a weak pull reads low and a strong one high. The optional target tick marks where
 * the solved make sits; the courts never show it in Moving Hoop (it would promise a make on a moving basket) or at
 * Realistic. No physics here and no knowledge of either renderer: a court calls show(power, opts) every frame of a
 * drag and hide() otherwise.
 */
export function createPowerMeter(stage, { placement = 'left' } = {}) {
    const horizontal = placement === 'bottom-right';
    const el = document.createElement('div');
    el.className = 'hoop-power' + (horizontal ? ' hoop-power-h' : '');
    el.setAttribute('role', 'meter');
    el.setAttribute('aria-label', 'Shot power');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');
    el.setAttribute('aria-valuenow', '0');
    el.innerHTML = '<span class="hoop-power-lbl">Power</span>'
        + '<span class="hoop-power-bar"><i class="hoop-power-fill"></i><b class="hoop-power-tick" hidden></b></span>'
        + '<span class="hoop-power-pct">0%</span>';
    el.hidden = true;
    const fill = el.querySelector('.hoop-power-fill'), tick = el.querySelector('.hoop-power-tick'), pct = el.querySelector('.hoop-power-pct');
    let shown = false, lastN = -1, lastText = '', lastTick = null;
    let enabled = true;           // Phase 18: "Show Shot Power Meter" (off: nothing of it on screen; the power itself is unchanged)

    function attach() { if (el.parentNode !== stage) stage.appendChild(el); }
    /**
     * @param {{ fraction: number, perfectFraction: number, pctOfMake: number }|null} power from aim.launchPower
     * @param {{ target?: boolean, pctText?: string|null }} [opts] target: draw the make tick; pctText: replaces "n%"
     */
    function show(power, opts) {
        if (!enabled || !power || !Number.isFinite(power.fraction)) return hide();
        const o = opts || {};
        attach();
        const f = Math.max(0, Math.min(1, power.fraction)), n = Math.round(f * 100);
        if (n !== lastN) {
            fill.style[horizontal ? 'width' : 'height'] = (f * 100).toFixed(1) + '%';
            el.setAttribute('aria-valuenow', String(n));
            el.classList.toggle('strong', f > 0.85);
            el.classList.toggle('weak', f < 0.2);
            lastN = n;
        }
        const text = o.pctText || (n + '%');
        if (text !== lastText) { pct.textContent = text; lastText = text; }
        const t = o.target && Number.isFinite(power.perfectFraction) ? Math.max(0, Math.min(1, power.perfectFraction)) : null;
        if (t !== lastTick) {
            tick.hidden = t === null;
            if (t !== null) tick.style[horizontal ? 'left' : 'bottom'] = (t * 100).toFixed(1) + '%';
            lastTick = t;
        }
        if (!shown) { el.hidden = false; shown = true; }
    }
    function hide() {
        if (!shown) return;
        el.hidden = true; shown = false;
    }
    function dispose() { hide(); if (el.parentNode) el.parentNode.removeChild(el); }
    function setEnabled(on) { enabled = on !== false; if (!enabled) { hide(); if (el.parentNode) el.parentNode.removeChild(el); } }
    return Object.freeze({ show, hide, dispose, setEnabled, el, get visible() { return shown; }, get enabled() { return enabled; } });
}
