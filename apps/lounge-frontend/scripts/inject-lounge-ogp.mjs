/**
 * Build-time post-processor injecting active persona Open Graph, Twitter Card, and `<title>` tags
 * into `dist/lounge-frontend/browser/index.html` after `ng build`.
 *
 * Environment variables:
 * - `ACTIVE_PERSONA_ID`: Optional persona identifier resolved by `@rebecca/persona` (`getActivePersona`).
 * - `LOUNGE_PUBLIC_ORIGIN`: Optional HTTPS/HTTP origin overriding `persona.metadata.lounge.ogp.publicOrigin`.
 *
 * Fails fast (non-zero exit via thrown `Error`) when `index.html` is unreadable, the HTML marker or
 * `<title>` element is missing, OGP metadata is invalid, or the image asset path escapes the build
 * output directory or does not reference a regular file.
 */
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

// Read directly without a separate existsSync/statSync pre-check to avoid TOCTOU races.
let rawHtml;
try {
  rawHtml = fs.readFileSync(indexHtmlPath, 'utf8');
} catch (err) {
  throw new Error(`Failed to read built Lounge HTML at "${indexHtmlPath}"`, { cause: err });
}

const persona = getActivePersona(process.env.ACTIVE_PERSONA_ID);
const loungeSpec = persona.metadata.lounge;

// Validate metadata and render HTML before touching image paths on disk.
const injectedHtml = injectLoungeOgpHtml(rawHtml, loungeSpec, process.env.LOUNGE_PUBLIC_ORIGIN);
const validatedImage = normalizeLoungeOgpImagePath(loungeSpec.ogp.imagePath);

const imageAssetPath = path.resolve(browserDir, ...validatedImage.path.split('/'));
const relPath = path.relative(browserDir, imageAssetPath);
if (
  !relPath ||
  relPath === '..' ||
  relPath.startsWith(`..${path.sep}`) ||
  path.isAbsolute(relPath)
) {
  throw new Error(`Resolved OGP image path escapes build output directory: "${imageAssetPath}"`);
}

let imageFd;
try {
  imageFd = fs.openSync(imageAssetPath, 'r');
  if (!fs.fstatSync(imageFd).isFile()) {
    throw new Error(`Lounge OGP image path is not a regular file: "${imageAssetPath}"`);
  }
} catch (err) {
  throw new Error(`Expected Lounge OGP image asset at "${imageAssetPath}"`, { cause: err });
} finally {
  if (imageFd !== undefined) {
    fs.closeSync(imageFd);
  }
}

fs.writeFileSync(indexHtmlPath, injectedHtml, 'utf8');

console.log(
  `[inject-lounge-ogp] Injected OGP metadata for persona="${persona.metadata.id}" into ${indexHtmlPath}`,
);
