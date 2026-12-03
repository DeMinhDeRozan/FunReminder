/* The video backgrounds in web/ASCII/.
 *
 * The same idea as sceneGifs.js, one step further: a short looping clip instead of a GIF.
 * A GIF of this length would be 20 MB+; H.264 does it in 3 MB, so a video is the cheap
 * option here, not the expensive one. scenes.js renders one <video class="fr-photo fr-video">
 * that covers the viewport exactly like the pictures do.
 *
 * Weight rules (all enforced in scenes.js / sw.js, not here):
 *   - only the chosen one is ever in the DOM, so only that file is fetched
 *   - never in the service worker's PRECACHE, and sw.js returns early for the video
 *     extensions and for range requests, so the worker never caches one either
 *   - the picker card uses the lazy still, so opening the picker downloads no video
 *   - reduced motion shows the still and fetches no video at all
 *   - the clip is paused while the tab is hidden and while Clock mode is up
 *
 * To add another: drop the file in web/ASCII/, make a still with tools/video_thumbs.py,
 * add a row. Keep it H.264 (.mp4) or VP9 (.webm), muted, a few seconds, and seamless.
 */
const DIR = 'ASCII/';

/*  id, name, blurb, file, still, ambient bed  */
const FILES = [
    ['bg-neon-city-rain', 'Neon city rain', 'Rain on a neon street, moving', 'neon-city-rain.mp4', 'neon-city-rain.png', 'rain'],
];

export const VIDEO_SCENES = FILES.map(([id, name, blurb, file, poster, ambient]) => ({
    id, name, blurb, ambient, tone: 'dark',
    video: DIR + file,
    poster: DIR + 'thumbs/' + poster
}));
