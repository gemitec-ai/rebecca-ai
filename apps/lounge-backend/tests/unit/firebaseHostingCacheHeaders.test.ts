import * as fs from 'node:fs';
import * as path from 'node:path';

interface HostingHeaderEntry {
  readonly key: string;
  readonly value: string;
}

interface HostingHeaderRule {
  readonly source?: string;
  readonly regex?: string;
  readonly headers: readonly HostingHeaderEntry[];
}

interface HostingSiteConfig {
  readonly site: string;
  readonly headers: readonly HostingHeaderRule[];
}

interface FirebaseConfig {
  readonly hosting: readonly HostingSiteConfig[];
}

function getHeaderValue(rule: HostingHeaderRule, key: string): string | undefined {
  return rule.headers.find((entry) => entry.key.toLowerCase() === key.toLowerCase())?.value;
}

describe('firebase.json Hosting Cache-Control headers', () => {
  const firebaseJsonPath = path.resolve(__dirname, '../../../../firebase.json');
  const config = JSON.parse(fs.readFileSync(firebaseJsonPath, 'utf8')) as FirebaseConfig;
  const expectedSites = [
    { site: 'rebecca-portal', immutableSource: '/assets/*.@(js|css)' },
    { site: 'rebecca-dashboard', immutableSource: '/*.@(js|css)' },
    { site: 'rebecca-lounge', immutableSource: '/*.@(js|css)' },
  ] as const;

  it.each(expectedSites)(
    'protects /api/** and /__/** while applying layered Cache-Control precedence for $site',
    ({ site, immutableSource }) => {
      const siteConfig = config.hosting.find((entry) => entry.site === site);
      if (!siteConfig) {
        throw new Error(`Missing hosting site configuration for ${site}`);
      }
      const rules = siteConfig.headers;

      const catchAllRule = rules.find((rule) => rule.source === '**');
      if (!catchAllRule) {
        throw new Error(`Missing catch-all security header rule for ${site}`);
      }
      expect(getHeaderValue(catchAllRule, 'Cache-Control')).toBeUndefined();

      const htmlIndex = rules.findIndex(
        (rule) => typeof rule.regex === 'string' && getHeaderValue(rule, 'Cache-Control') === 'no-cache',
      );
      expect(htmlIndex).toBeGreaterThan(-1);

      const htmlRule = rules[htmlIndex];
      const regexSource = htmlRule?.regex;
      if (!regexSource) {
        throw new Error(`Missing RE2 regex for HTML Cache-Control rule in ${site}`);
      }
      expect(regexSource).not.toMatch(/\(\?[!<=]/);
      expect(regexSource).not.toMatch(/\\[1-9]/);

      const htmlPattern = new RegExp(regexSource);
      const shouldMatch = [
        '/',
        '/index.html',
        '/chat',
        '/accounts',
        '/app',
        '/apis',
        '/legal',
        '/assets/favicon.png',
        '/main-ABC123.js',
        '/styles-XYZ789.css',
        '/_custom',
        '/__custom',
      ];
      for (const routePath of shouldMatch) {
        expect(htmlPattern.test(routePath)).toBe(true);
      }

      const mustNotMatch = [
        '/api',
        '/api/',
        '/api/v1/lounge/config',
        '/api/v1/lounge/gallery/img',
        '/__',
        '/__/',
        '/__/auth/handler',
      ];
      for (const routePath of mustNotMatch) {
        expect(htmlPattern.test(routePath)).toBe(false);
      }

      const assetsIndex = rules.findIndex(
        (rule) =>
          rule.source === '/assets/**' &&
          getHeaderValue(rule, 'Cache-Control') === 'public, max-age=3600',
      );
      const rootImagesIndex = rules.findIndex(
        (rule) =>
          rule.source === '/*.@(ico|png|svg|webp|jpg|jpeg)' &&
          getHeaderValue(rule, 'Cache-Control') === 'public, max-age=3600',
      );
      const immutableIndex = rules.findIndex(
        (rule) =>
          rule.source === immutableSource &&
          getHeaderValue(rule, 'Cache-Control') === 'public, max-age=31536000, immutable',
      );

      expect(assetsIndex).toBeGreaterThan(htmlIndex);
      expect(rootImagesIndex).toBeGreaterThan(htmlIndex);
      expect(immutableIndex).toBeGreaterThan(assetsIndex);
      expect(immutableIndex).toBeGreaterThan(rootImagesIndex);
    },
  );
});
