# three.js 0.187.0 (vendored, unmodified)

- Source: https://registry.npmjs.org/three/-/three-0.187.0.tgz (npm `three@0.187.0`, tarball sha1 `face29ee2de9bcc31a1b573a76f224e35e0b2894`)
- Files: `build/three.module.js`, `build/three.core.js` (the module imports `./three.core.js`), `LICENSE` (MIT).
- Loaded only by `web/js/basketball/immersive/court3d.js`, which the HOOP controller imports dynamically after the
  player picks "Immersive 3D". Normal chat and the Classic court never request these files.
- To upgrade: replace this folder with a new version folder and change the one import path in `court3d.js`.
- Phase 12: `examples/jsm/loaders/GLTFLoader.js`, `examples/jsm/utils/BufferGeometryUtils.js`,
  `examples/jsm/utils/SkeletonUtils.js` from the same tarball (`examples/jsm/...`). One change only: the bare
  specifier `from 'three'` is rewritten to `from '../../../three.module.js'` so the browser loads them without an
  import map. Imported only by `web/js/basketball/immersive/courtModel.js` (the court model behind Immersive 3D).
