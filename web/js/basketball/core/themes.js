/* FunReminder Basketball V2 · core/themes.js (Phase 08). Pure ES module: no DOM, no storage, no clock.
 *
 * Court themes (original palettes) shared by the Classic 2D and Immersive 3D renderers, plus the player's
 * basketball display preferences (theme, Immersive graphics quality) with versioned defaults.
 * Colours only: geometry, physics and the opaque backboard (= its collider box) never change with a theme.
 * Every palette keeps the court lines, the board markings and the rim readable against what is behind them
 * (contrast checked by tools/basketball/themes08.test.mjs, WCAG relative luminance, >= 3:1 for lines).
 */
const freeze = o => Object.freeze(o);

export const THEMES = freeze({
    /* the current court, unchanged */
    default: freeze({
        id: 'default', name: 'Classic teal',
        bgTop: '#1B3A42', bg: '#0A1B1E',                  // stage / sky gradient, fog
        floor: '#8A5A32', paint: '#1F4E52', line: '#EEE7D2',
        board: '#E9E4D6', boardEdge: '#3A4A4C', boardMark: '#A8681C',  // brass, deep enough to read on the board
        rim: '#D9A441', rimHi: '#F4D48A', rim3d: '#D4602A', net: '#F4EFE2', support: '#2B3A3C',
        floorLine2d: 'rgba(238,231,210,.10)',
        hemiSky: '#F4E9CF', hemiGround: '#1B2A2C', hemi: 1.6, sun: 1.4
    }),
    /* daylight park court: sky, asphalt, green key */
    outdoor: freeze({
        id: 'outdoor', name: 'Outdoor',
        bgTop: '#BFE0F2', bg: '#467CA8',
        floor: '#4B5158', paint: '#2E6B4C', line: '#F7F5EE',
        board: '#F4F4EF', boardEdge: '#25323B', boardMark: '#C8372A',
        rim: '#C8372A', rimHi: '#F08A6E', rim3d: '#C8372A', net: '#FFFFFF', support: '#2D3A44',
        floorLine2d: 'rgba(247,245,238,.55)',
        hemiSky: '#FFFFFF', hemiGround: '#55606A', hemi: 2.0, sun: 1.8
    }),
    /* night court under lights: deep blue, cool lines, warm rim */
    night: freeze({
        id: 'night', name: 'Night',
        bgTop: '#1A2148', bg: '#05070F',
        floor: '#3A2F4A', paint: '#24395E', line: '#A8E6FF',
        board: '#DCE4F0', boardEdge: '#6E80C0', boardMark: '#C02E72',
        rim: '#FF8A3D', rimHi: '#FFC08A', rim3d: '#D9561A', net: '#D6ECFF', support: '#20264A',
        floorLine2d: 'rgba(168,230,255,.35)',
        hemiSky: '#B9C8FF', hemiGround: '#120F1E', hemi: 1.2, sun: 1.1
    })
});
export const THEME_IDS = freeze(Object.keys(THEMES));
export const DEFAULT_THEME = 'default';
export const getTheme = id => THEMES[id] || THEMES[DEFAULT_THEME];

/** Immersive 3D graphics quality. auto = decided by the device and then by measured frame times. */
export const QUALITY_IDS = freeze(['auto', 'low', 'high']);
export const QUALITY_NAMES = freeze({ auto: 'Auto', low: 'Low', high: 'High' });
export const DEFAULT_QUALITY = 'auto';
/** what each concrete level changes: drawing only (never the simulation, results or the preview path itself) */
export const QUALITY_LEVELS = freeze({
    /* Phase 11 + Phase 20A (graphics only, gameplay simulation stays at 240 Hz on every level): drawn net lattice,
       shadows (shadow map size, 0 = soft blob shadow only), canvas textures, IBL / sky / floodlight / weather detail.
       High keeps the reference net/shadow config (1/480 s, 60 steps, 12 × 9 net, 2048 shadow map). */
    low: freeze({ maxPixelRatio: 1, antialias: false, ballSegments: [16, 10], rimSegments: [6, 24], netSegments: [8, 2], previewEvery: 6, lineCircleSegments: 24,
                  netCols: 8, netRows: 6, netStep: 1 / 120, netMaxSteps: 6, netIters: 3, ropeRadialSegments: 3, knots: false,
                  shadows: false, shadowMap: 0, ballTexture: freeze([256, 128]), ballBump: false, ballNormal: false, floorTexture: 256, boardTexture: 256,
                  ibl: false, envIntensity: 0, anisotropy: 2, skySegments: freeze([16, 10]), skyStars: 0,
                  floodGlow: true, floodBeams: false, ambientMotes: 0, rainDrops: 120, rimHooks: false, lineWidth: 0.05,
                  hoopShake: 0.6, stanchionShake: false, netWhip: 0.65 }),
    high: freeze({ maxPixelRatio: 2, antialias: true, ballSegments: [48, 28], rimSegments: [10, 48], netSegments: [16, 4], previewEvery: 3, lineCircleSegments: 48,
                   netCols: 12, netRows: 9, netStep: 1 / 480, netMaxSteps: 60, netIters: 6, ropeRadialSegments: 6, knots: true,
                   shadows: true, shadowMap: 2048, ballTexture: freeze([1024, 512]), ballBump: true, ballNormal: true, floorTexture: 1024, boardTexture: 1024,
                   ibl: true, envIntensity: 0.9, anisotropy: 8, skySegments: freeze([32, 20]), skyStars: 260,
                   floodGlow: true, floodBeams: true, ambientMotes: 90, rainDrops: 420, rimHooks: true, lineWidth: 0.05,
                   hoopShake: 1.0, stanchionShake: true, netWhip: 1.0 })
});
/** auto: start from the device, then step down once if frames are slow (median over a busy window) */
export const AUTO_QUALITY = freeze({ slowFrameMs: 26, windowFrames: 90 });
export function autoQuality(device) {
    const d = device || {};
    const weak = (d.cores && d.cores <= 4) || (d.memoryGB && d.memoryGB <= 4) || (d.saveData === true);
    return weak ? 'low' : 'high';
}

export const PREFS_VERSION = 1;
/** Phase 13: + aim (the player's Aim correction choice; applies on Easy, Normal and Hard, never on Realistic) */
/* Phase 18: meter ("Show Shot Power Meter", default on) and pranks ("Roo's Random Pranks", default on); an older stored
   object without them keeps its choices and takes the defaults (same version: both fields are optional) */
export function defaultHoopPrefs() { return { v: PREFS_VERSION, theme: DEFAULT_THEME, quality: DEFAULT_QUALITY, aim: false, meter: true, pranks: true }; }
/** anything stored (missing, foreign, older, hand-edited) -> valid prefs */
export function normalizeHoopPrefs(raw) {
    const p = defaultHoopPrefs();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== PREFS_VERSION) return p;
    if (THEME_IDS.includes(raw.theme)) p.theme = raw.theme;
    if (QUALITY_IDS.includes(raw.quality)) p.quality = raw.quality;
    if (typeof raw.aim === 'boolean') p.aim = raw.aim;
    if (typeof raw.meter === 'boolean') p.meter = raw.meter;
    if (typeof raw.pranks === 'boolean') p.pranks = raw.pranks;
    return p;
}

/** the stage background behind both renderers (a CSS value; Classic draws over it, 3D covers it) */
export function stageBackground(id) { const t = getTheme(id); return 'radial-gradient(130% 95% at 50% 0%, ' + t.bgTop + ', ' + t.bg + ' 78%)'; }

/** WCAG 2 contrast ratio of two #RRGGBB colours */
export function contrast(a, b) {
    const lum = h => {
        const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
