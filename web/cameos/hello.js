/* Cameo: "Oi, {name}!" — the hello on every visit (see js/features/greeting.js).
 * Roo's head here is the picture in cameos/roo-hello-head.webp (mullet, wayfarers, smirk: the look the site owner
 * picked), on the drawn body in a navy suit. The picture has its own face, so the rig's eyes/brows are off (noFace).
 * The line is always passed in by the greeting (it carries the user's name), so `line`
 * below is only a fallback.
 * Beats: two hops in from the left → lands, head tilt → big wave while the bubble pops →
 * shades dip + wink → a quick cheeky finger (clean mode: a fist shake) → turns and hops off left.
 */
FRCameos.register({
    id: 'hello',
    line: "G'day, legend.",
    duration: 5000,
    poseAt: 1700,

    /* Sunday best: a navy suit (jacket, shirt, red tie, sleeves with cuffs, trousers; feet stay bare,
     * he's a kangaroo) and an Aussie mullet: short spikes on top, the long "party" at the back,
     * which sits behind the photo head and swings on its own joint ("mullet"). */
    // gradients for the drawn head and the suit (one cameo plays at a time, so fixed ids are fine)
    images: ['roo-hello-head.webp'],      // decoded before the cameo is built (cameo-core loadExtra)

    // gradients for the suit (one cameo plays at a time, so fixed ids are fine)
    defs:
        '<linearGradient id="rooSuit" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#16213A"/><stop offset=".45" stop-color="#243656"/><stop offset="1" stop-color="#2E4570"/></linearGradient>' +
        '<linearGradient id="rooSuitD" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#121B30"/><stop offset="1" stop-color="#1E2D4A"/></linearGradient>',

    outfit: function () {
        var ink = ' stroke="#1E1612" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"';
        var thin = ' stroke="#1E1612" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"';
        var SUIT = 'url(#rooSuit)', SUIT_D = 'url(#rooSuitD)', LAPEL = '#2B4168', SHIRT = '#EEE6CE', TIE = '#C8362B';
        function sleeve(fill) {
            return {
                upper: '<path d="M-10,-3 C-15,9 -13,26 -5,34 L6,34 C13,26 15,9 10,-3 C6,-11 -6,-11 -10,-3 Z" fill="' + fill + '"' + ink + '/>' +
                       '<path d="M-6,4 C-8,14 -7,22 -4,28" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="3"/>',
                fore: '<path d="M-9.5,-3 C-10.5,10 -8.5,19 -6.5,23 L6.5,23 C8.5,19 10.5,10 9.5,-3 Z" fill="' + fill + '"' + ink + '/>' +
                      '<path d="M-7,20 L7,20 L7.5,27 L-7.5,27 Z" fill="' + SHIRT + '"' + thin + '/>'
            };
        }
        var front = sleeve(SUIT), back = sleeve(SUIT_D);
        function thigh(fill) {
            return '<path d="M-22,-13 C-42,10 -33,59 2,66 C32,71 51,51 42,27 C34,3 15,-23 -22,-13 Z" fill="' + fill + '"' + ink + '/>' +
                   '<path d="M6,-6 C14,14 18,36 14,58" fill="none" stroke="rgba(0,0,0,.28)" stroke-width="2"/>';
        }
        function shin(fill) {
            return '<path d="M-9,-6 C-13,9 -21,26 -24,35 L-11,40 C-6,30 3,12 9,0 Z" fill="' + fill + '"' + ink + '/>' +
                   '<path d="M-24,35 L-11,40" fill="none" stroke="' + SUIT_D + '" stroke-width="3"/>';
        }
        var base = (window.FRCameos && FRCameos.base) || 'cameos/';
        return {
            noFace: true,
            // 520x651 source cut-out scaled 0.27 unit/px: nose -> (3,-27), chin -> (0,-3), hair falls onto the collar
            headArt:
                '<image href="' + base + 'roo-hello-head.webp" x="-69" y="-159.6" width="140.4" height="175.8"/>' +
                '<circle data-m="top2" cx="0" cy="-150" r=".8" fill="none"/>',
            shadesArt: '',
            // a glint that twinkles across the right lens (stands in for the wink, which this face can't do)
            face:
                '<g transform="translate(15,-74)"><g data-j="glint" opacity="0">' +
                  '<path d="M0,-11 L2.4,-2.4 L11,0 L2.4,2.4 L0,11 L-2.4,2.4 L-11,0 L-2.4,-2.4 Z" fill="#FFFDF4"/>' +
                  '<circle r="2.6" fill="#FFFFFF"/>' +
                '</g></g>',
            torso:
                // jacket
                '<path d="M-34,7 C-45,-30 -45,-72 -34,-99 C-27,-116 -9,-127 5,-127 C21,-127 40,-118 47,-99 C55,-78 52,-48 45,-22 C40,-1 22,13 2,13 C-14,13 -30,13 -34,7 Z" fill="' + SUIT + '"' + ink + '/>' +
                '<path d="M-26,-90 C-30,-60 -30,-30 -24,0" fill="none" stroke="rgba(255,255,255,.10)" stroke-width="5"/>' +
                // shirt V + tie
                '<path d="M3,-125 L31,-121 L20,-76 Z" fill="' + SHIRT + '"' + thin + '/>' +
                '<path d="M14,-119 L22,-119 L22.5,-111 L26,-86 L18.5,-76 L11,-86 L13.5,-111 Z" fill="' + TIE + '"' + thin + '/>' +
                '<path d="M14,-111 L22.5,-111" fill="none" stroke="#8E241E" stroke-width="1.6"/>' +
                // lapels
                '<path d="M3,-125 L20,-76 L8,-90 L-4,-112 Z" fill="' + LAPEL + '"' + ink + '/>' +
                '<path d="M31,-121 L20,-76 L34,-95 L42,-110 Z" fill="' + LAPEL + '"' + ink + '/>' +
                // buttons, pocket square, front edge
                '<path d="M20,-76 C22,-50 23,-25 20,8" fill="none" stroke="#11192A" stroke-width="2"/>' +
                '<circle cx="24" cy="-60" r="2.6" fill="#D9A441"' + thin + '/><circle cx="24.5" cy="-42" r="2.6" fill="#D9A441"' + thin + '/>' +
                '<path d="M-23,-92 L-9,-92 L-11,-86 L-21,-86 Z" fill="#11192A"/>' +
                '<path d="M-22,-92 L-18,-99 L-15,-93 L-12,-100 L-10,-92 Z" fill="#D9A441"' + thin + '/>' +
                // the name badge from before, now pinned to the lapel
                '<g transform="translate(-26,-74) scale(.72)">' +
                  '<rect x="0" y="0" width="38" height="24" rx="4" fill="' + SHIRT + '"' + ink + '/>' +
                  '<rect x="0" y="0" width="38" height="8" rx="3" fill="' + TIE + '"/>' +
                  '<g transform="translate(19,0)"><g data-j="badgeTx"><text x="0" y="20" text-anchor="middle" font-family="Big Shoulders Display, Arial Narrow, sans-serif" font-weight="900" font-size="10" fill="#261804">ROO</text></g></g>' +
                '</g>',
            upperF: front.upper, foreF: front.fore, upperB: back.upper, foreB: back.fore,
            thighF: thigh(SUIT), shinF: shin(SUIT), thighB: thigh(SUIT_D), shinB: shin(SUIT_D)
        };
    },

    build: function (ctx) {
        var E = ctx.E, W = ctx.W, D = ctx.D;
        var r = ctx.roo(this.outfit());
        var j = r.j;
        var S = -W - 240, X1 = -W * 0.42, A = S + (X1 - S) * 0.5;

        /* ---------- path: two hops in, stand, two hops back out ---------- */
        ctx.kT(j.root, [
            [0, S, 0], [200, (S + A) / 2, -90, 0, 1, 1, E.rise], [420, A, 0, 0, 1.1, 0.88, E.grav], [500, A, 0, 0, 1, 1, E.out],
            [700, (A + X1) / 2, -80, 0, 1, 1, E.rise], [920, X1, 0, 0, 1.12, 0.86, E.grav], [1040, X1, 0, 0, 1, 1, E.out],
            [3800, X1, 0], [3880, X1, 0, 0, 1.08, 0.9, E.out],
            [4080, (X1 + A) / 2, -86, 0, 1, 1, E.rise], [4300, A - 20, 0, 0, 1.08, 0.9, E.grav],
            [4520, (A + S) / 2, -90, 0, 1, 1, E.rise], [4760, S + 40, 0, 0, 1.06, 0.92, E.grav], [D, S - 60, -30]
        ]);
        ctx.autoShadow(r.shadow, r.m.footF, 0, D);

        /* ---------- facing: arrives looking right (at the page), leaves looking left ---------- */
        ctx.kT(j.flip, [[0, 0, 0, 0, 1, 1], [3760, 0, 0, 0, 1, 1], [3820, 0, 0, 0, 0.06, 1, E.in], [3880, 0, 0, 0, -1.06, 1, E.out], [3940, 0, 0, 0, -1, 1]]);
        // keep "ROO" readable once he has turned around
        ctx.kT(j.badgeTx, [[0, 0, 0, 0, 1, 1], [3820, 0, 0, 0, 1, 1, E.step], [3820, 0, 0, 0, -1, 1]]);

        /* ---------- body + head ---------- */
        ctx.kR(j.body, [[0, -8], [200, 4], [420, -10], [700, 4], [920, -10], [1100, 0], [1400, 3], [2000, -2], [2600, 3], [3100, -4],
            [3300, 6], [3600, 0], [3880, -6], [4080, 6], [4300, -8], [4520, 6], [4760, -8]]);
        ctx.kT(j.head, [[0, 0, 0, -6], [420, 0, 4, 6], [920, 0, 4, 6], [1120, 0, 0, 0], [1300, 0, -2, 10, 1, 1, E.out], [1900, 0, -2, 10],
            [2200, 0, 0, -6], [2600, 0, 0, 0], [3200, 0, -4, -8, 1, 1, E.back], [3600, 0, 0, 0]]);
        ctx.kT(j.headS, [[0, 0, 0, 0, 1, 1], [420, 0, 0, 0, 1.08, 0.92, E.out], [520, 0, 0, 0, 1, 1], [920, 0, 0, 0, 1.08, 0.92, E.out], [1040, 0, 0, 0, 1, 1]]);
        // (the hair is part of the head picture, so it rides the head's own bounce and tilt)

        /* ---------- front arm: the wave, then the cheeky bit ---------- */
        var shF = [[0, -40], [420, -20], [920, -20], [1080, -30], [1220, -150, E.back]];
        var elF = [[0, -30], [1080, -40], [1220, -20]];
        for (var t = 1220, k = 0; t < 2600; t += 180, k++) elF.push([t + 180, k % 2 ? -10 : -62, E.io]);   // wave from the elbow
        shF.push([2600, -150], [2800, -60, E.io], [3100, -40], [3180, -112, E.snap], [3260, -100], [3600, -104], [3700, -40, E.out], [4080, -60], [4520, -30]);
        elF.push([2800, -40], [3100, -60], [3180, -86, E.snap], [3260, -78], [3600, -80], [3700, -40]);
        ctx.kR(j.shF, shF); ctx.kR(j.elF, elF);
        ctx.kT(j.wrF, [[0, 0, 0, 0, 1], [1220, 0, 0, 0, 1.2], [2600, 0, 0, 0, 1.2], [2800, 0, 0, 0, 1],
            [3140, 0, 0, 0, 1, 1, E.out], [3200, 0, 0, 8, 1.6, 1.6, E.back], [3300, 0, 0, 0, 1.42],
            [3360, 0, 0, -10, 1.42], [3420, 0, 0, 10, 1.42], [3480, 0, 0, -10, 1.42], [3540, 0, 0, 0, 1.42],      // shake: reads as a fist shake in clean mode
            [3600, 0, 0, 0, 1.42], [3700, 0, 0, 0, 1]]);
        ctx.hand(r, 'F', [[0, 'fist'], [3190, 'finger'], [3620, 'fist']]);

        /* ---------- back arm: hand on hip, then swings for the hops ---------- */
        ctx.kR(j.shB, [[0, -20], [1080, -20], [1300, 30, E.out], [3700, 30], [3880, -30], [4300, -10], [4760, -30]]);
        ctx.kR(j.elB, [[0, -30], [1080, -30], [1300, -110, E.out], [3700, -110], [3880, -30]]);

        /* ---------- legs: tuck on each hop ---------- */
        var hopT = [[0, 0], [200, 1], [420, 0], [700, 1], [920, 0], [3880, -1], [4080, 1], [4300, 0], [4520, 1], [4760, 0]];
        var hip = [], knee = [], ankle = [];
        hopT.forEach(function (p) {
            var t = p[0], s = p[1];
            hip.push([t, s === 1 ? 18 : s === -1 ? -24 : -6]);
            knee.push([t, s === 1 ? -6 : s === -1 ? 34 : 10]);
            ankle.push([t, s === 1 ? 26 : 0]);
        });
        ctx.kR(j.hipF, hip); ctx.kR(j.hipB, hip.map(function (p) { return [p[0], p[1] + 6]; }));
        ctx.kR(j.kneeF, knee); ctx.kR(j.kneeB, knee);
        ctx.kR(j.ankleF, ankle); ctx.kR(j.ankleB, ankle);
        ctx.kR(j.tail1, [[0, -6], [200, 14], [420, -12], [700, 14], [920, -12], [1300, 4], [2000, -4], [2800, 4], [3880, -16], [4080, 14], [4300, -12], [4520, 14], [4760, -12]]);
        ctx.kR(j.tail2, [[0, 0], [420, 16], [920, 16], [1600, 4], [2400, -4], [4300, 16], [4760, 16]]);

        /* ---------- glint across the right lens, where the wink used to be, plus a cocky head tilt ---------- */
        ctx.kT(j.glint, [[0, 0, 0, 0, 0.1, 0.1], [2820, 0, 0, 0, 0.1, 0.1], [2900, 0, 0, 45, 1.35, 1.35, E.back], [3060, 0, 0, 90, 0.9, 0.9], [3160, 0, 0, 120, 0.1, 0.1, E.in]]);
        ctx.kO(j.glint, [[0, 0], [2820, 0], [2860, 1], [3100, 1], [3170, 0]]);

        /* ---------- sound + line ---------- */
        [420, 920].forEach(function (t) { ctx.at(t, function () { ctx.sfx.bounce(0.6); }); });
        ctx.at(1220, function () { ctx.sfx.pop(); });
        ctx.at(2910, function () { ctx.sfx.squeak(); });
        ctx.at(3180, function () { ctx.sfx.swish(); });
        [4300, 4760].forEach(function (t) { ctx.at(t, function () { ctx.sfx.bounce(0.5); }); });
        ctx.say(ctx.line || this.line, 1200, 2500, r.m.top2);
    }
});
