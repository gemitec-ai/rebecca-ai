import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// `@rebecca/persona` is loaded strictly in this build-time script (paired with `turbo.json`
// `lounge-frontend#build` dependency) so Angular runtime `src/` stays decoupled from persona code.
const require = createRequire(import.meta.url);
const {
  getActivePersona,
  injectLoungeOgpHtml,
  normalizeLoungeOgpImagePath,
} = require('@rebecca/persona');

const browserDir = path.resolve(import.meta.dirname, '..', 'dist', 'lounge-frontend', 'browser');
const indexHtmlPath = path.join(browserDir, 'index.html');

if (!fs.existsSync(indexHtmlPath) || !fs.statSync(indexHtmlPath).isFile()) {
  throw new Error(`Expected built Lounge HTML at "${indexHtmlPath}"`);
}

const persona = getActivePersona(process.env.ACTIVE_PERSONA_ID);
const loungeSpec = persona.metadata.lounge;

const rawHtml = fs.readFileSync(indexHtmlPath, 'utf8');
// Validate metadata and render HTML before touching image paths on disk.
const injectedHtml = injectLoungeOgpHtml(rawHtml, loungeSpec, process.env.LOUNGE_PUBLIC_ORIGIN);
const validatedImage = normalizeLoungeOgpImagePath(loungeSpec.ogp.imagePath);

const imageAssetPath = path.resolve(browserDir, ...validatedImage.path.split('/'));
const relPath = path.relative(browserDir, imageAssetPath);
if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
  throw new Error(`Resolved OGP image path escapes build output directory: "${imageAssetPath}"`);
}
if (!fs.existsSync(imageAssetPath) || !fs.statSync(imageAssetPath).isFile()) {
  throw new Error(`Expected Lounge OGP image asset at "${imageAssetPath}"`);
}

fs.writeFileSync(indexHtmlPath, injectedHtml, 'utf8');

console.log(
  `[inject-lounge-ogp] Injected OGP metadata for persona="${persona.metadata.id}" into ${indexHtmlPath}`,
);
