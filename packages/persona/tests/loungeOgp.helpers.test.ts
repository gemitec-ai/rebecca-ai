import {
  injectLoungeOgpHtml,
  LOUNGE_OGP_IMAGE_DIMENSIONS,
  LOUNGE_OGP_META_MARKER,
  normalizeLoungeOgpImagePath,
  REBECCA_METADATA,
  renderLoungeOgpMeta,
  type PersonaLoungeSpec,
} from '../src';

const BASE_LOUNGE: PersonaLoungeSpec = {
  brandName: 'Synthetic Lounge',
  portalOrigin: 'https://example.com',
  avatarPath: 'assets/persona_cutout.webp',
  chatIconPath: 'assets/avatars/persona_icon.png',
  emotionAvatarPaths: {
    NEUTRAL: 'assets/avatars/persona_neutral.png',
    HAPPY: 'assets/avatars/persona_happy.png',
    TEASING: 'assets/avatars/persona_teasing.png',
    SHY: 'assets/avatars/persona_shy.png',
    EXCITED: 'assets/avatars/persona_excited.png',
    THOUGHTFUL: 'assets/avatars/persona_thoughtful.png',
    SURPRISED: 'assets/avatars/persona_surprised.png',
  },
  ogp: {
    publicOrigin: 'https://lounge.example.com',
    title: 'Synthetic Private Lounge',
    description: 'Private 1-on-1 AI conversation space.',
    imagePath: 'assets/ogp_lounge.jpg',
    imageAlt: 'Synthetic Private Lounge banner',
    twitterHandle: '@synthetic_ai',
  },
};

describe('loungeOgp.helpers', () => {
  test('renders full OGP and Twitter Card meta tags with absolute HTTPS URLs for Rebecca', () => {
    const rendered = renderLoungeOgpMeta(REBECCA_METADATA.lounge);

    expect(rendered).toContain('<meta name="title" content="Rebecca Private Lounge | GEMITEC">');
    expect(rendered).toContain('<meta name="description" content="');
    expect(rendered).toContain('<link rel="canonical" href="https://lounge.rebecca-ai.net/">');
    expect(rendered).toContain('<meta property="og:type" content="website">');
    expect(rendered).toContain('<meta property="og:site_name" content="Rebecca Private Lounge">');
    expect(rendered).toContain('<meta property="og:url" content="https://lounge.rebecca-ai.net/">');
    expect(rendered).toContain('<meta property="og:title" content="Rebecca Private Lounge | GEMITEC">');
    expect(rendered).toContain(
      '<meta property="og:image" content="https://lounge.rebecca-ai.net/assets/ogp_lounge.jpg">',
    );
    expect(rendered).toContain('<meta property="og:image:type" content="image/jpeg">');
    expect(rendered).toContain(
      `<meta property="og:image:width" content="${LOUNGE_OGP_IMAGE_DIMENSIONS.width}">`,
    );
    expect(rendered).toContain(
      `<meta property="og:image:height" content="${LOUNGE_OGP_IMAGE_DIMENSIONS.height}">`,
    );
    expect(rendered).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(rendered).toContain('<meta name="twitter:site" content="@rebecca_ai_gal">');
    expect(rendered).toContain('<meta name="twitter:creator" content="@rebecca_ai_gal">');
    expect(rendered).toContain('<meta name="twitter:url" content="https://lounge.rebecca-ai.net/">');
    expect(rendered).toContain(
      '<meta name="twitter:image" content="https://lounge.rebecca-ai.net/assets/ogp_lounge.jpg">',
    );
  });

  test('injects escaped title and meta block, strips trailing slash on originOverride, and preserves $&', () => {
    const html = `<!doctype html><html><head><title>Private Lounge</title>\n  ${LOUNGE_OGP_META_MARKER}\n</head></html>`;
    const specialLounge: PersonaLoungeSpec = {
      ...BASE_LOUNGE,
      brandName: 'Brand & "Co"',
      ogp: {
        ...BASE_LOUNGE.ogp,
        title: 'Lounge <1> $& "Live"',
        description: "One's own <space> & $&",
        imagePath: '/assets/ogp_banner.webp',
        imageAlt: 'Alt "quote"',
      },
    };

    const output = injectLoungeOgpHtml(html, specialLounge, '  https://staging.example.com/  ');

    expect(output).not.toContain(LOUNGE_OGP_META_MARKER);
    expect(output).toContain('<title>Lounge &lt;1&gt; $&amp; &quot;Live&quot;</title>');
    expect(output).toContain('<meta property="og:site_name" content="Brand &amp; &quot;Co&quot;">');
    expect(output).toContain(
      '<meta property="og:description" content="One&#39;s own &lt;space&gt; &amp; $&amp;">',
    );
    expect(output).toContain(
      '<meta property="og:image" content="https://staging.example.com/assets/ogp_banner.webp">',
    );
    expect(output).toContain('<meta property="og:image:type" content="image/webp">');
    expect(output).toContain('<meta name="twitter:image:alt" content="Alt &quot;quote&quot;">');
  });

  test('detects PNG mime type and supports jpeg extension', () => {
    const pngMeta = renderLoungeOgpMeta({
      ...BASE_LOUNGE,
      ogp: { ...BASE_LOUNGE.ogp, imagePath: 'assets/ogp.png' },
    });
    expect(pngMeta).toContain('<meta property="og:image:type" content="image/png">');

    const jpegMeta = renderLoungeOgpMeta({
      ...BASE_LOUNGE,
      ogp: { ...BASE_LOUNGE.ogp, imagePath: 'assets/ogp.JPEG' },
    });
    expect(jpegMeta).toContain('<meta property="og:image:type" content="image/jpeg">');
  });

  test('supports whitespace origin fallback, http localhost, and title attributes', () => {
    const wsMeta = renderLoungeOgpMeta(BASE_LOUNGE, '   ');
    expect(wsMeta).toContain('<link rel="canonical" href="https://lounge.example.com/">');

    const localMeta = renderLoungeOgpMeta(BASE_LOUNGE, 'http://localhost:4300/');
    expect(localMeta).toContain(
      '<meta property="og:image" content="http://localhost:4300/assets/ogp_lounge.jpg">',
    );

    const htmlWithAttr = `<html><head><title lang="ja">Old</title>${LOUNGE_OGP_META_MARKER}</head></html>`;
    const injected = injectLoungeOgpHtml(htmlWithAttr, BASE_LOUNGE);
    expect(injected).toContain('<title>Synthetic Private Lounge</title>');
    expect(injected).not.toContain('<title lang="ja">');
  });

  test('fails fast for invalid origin overrides and preserves URL parse cause', () => {
    const credentialOrigin = `https://${['test_user', 'placeholder'].join(':')}@example.com`;
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'javascript:alert(1)')).toThrow(
      'must use http or https protocol',
    );
    try {
      renderLoungeOgpMeta(BASE_LOUNGE, 'not a url');
      throw new Error('Expected renderLoungeOgpMeta to throw for invalid URL');
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('Invalid Lounge OGP publicOrigin');
      expect((err as Error).cause).toMatchObject({ name: 'TypeError' });
    }
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, credentialOrigin)).toThrow(
      'must not include credentials',
    );
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'https://example.com?foo=bar')).toThrow(
      'must not include query or hash',
    );
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'https://example.com?')).toThrow(
      'must not include query or hash',
    );
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'https://example.com#section')).toThrow(
      'must not include query or hash',
    );
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'https://example.com#')).toThrow(
      'must not include query or hash',
    );
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'https://exam\nple.com')).toThrow(
      'must not contain control characters',
    );
    expect(() => renderLoungeOgpMeta(BASE_LOUNGE, 'https://example.com/subpath')).toThrow(
      'must not include a subpath',
    );
  });

  test('fails fast for invalid imagePath, twitterHandle, blank fields, or control characters', () => {
    expect(() => normalizeLoungeOgpImagePath('../secret.png')).toThrow('invalid path segment');
    expect(() => normalizeLoungeOgpImagePath('assets/../a.png')).toThrow('invalid path segment');
    expect(() => normalizeLoungeOgpImagePath('assets/./a.png')).toThrow('invalid path segment');
    expect(() => normalizeLoungeOgpImagePath('assets//a.png')).toThrow('invalid path segment');
    expect(() => normalizeLoungeOgpImagePath('//cdn.example.com/ogp.jpg')).toThrow(
      'must not be protocol-relative',
    );
    expect(() => normalizeLoungeOgpImagePath('assets/%2e%2e/a.png')).toThrow(
      'encoded traversal sequences',
    );
    expect(() => normalizeLoungeOgpImagePath('assets/a\nb.jpg')).toThrow('control characters');
    expect(() => normalizeLoungeOgpImagePath('assets/ogp.jpg?x=.jpg')).toThrow(
      'must not contain query, hash, or whitespace',
    );
    expect(() => normalizeLoungeOgpImagePath('assets/ogp.jpg#.jpg')).toThrow(
      'must not contain query, hash, or whitespace',
    );
    expect(() => normalizeLoungeOgpImagePath('assets/my banner.jpg')).toThrow(
      'must not contain query, hash, or whitespace',
    );
    expect(() => normalizeLoungeOgpImagePath('assets/.jpg')).toThrow(
      'must include a filename before extension',
    );
    expect(() => normalizeLoungeOgpImagePath('assets\\ogp.jpg')).toThrow(
      'must not contain backslashes',
    );
    expect(() => normalizeLoungeOgpImagePath('https://cdn.example.com/ogp.jpg')).toThrow(
      'must be a relative asset path',
    );
    expect(() => normalizeLoungeOgpImagePath('assets/ogp.svg')).toThrow('must end with one of');
    expect(() =>
      renderLoungeOgpMeta({
        ...BASE_LOUNGE,
        ogp: { ...BASE_LOUNGE.ogp, twitterHandle: 'missing_at' },
      }),
    ).toThrow('twitterHandle is invalid');
    expect(() =>
      renderLoungeOgpMeta({
        ...BASE_LOUNGE,
        ogp: { ...BASE_LOUNGE.ogp, twitterHandle: '@a' },
      }),
    ).not.toThrow();
    expect(() =>
      renderLoungeOgpMeta({
        ...BASE_LOUNGE,
        ogp: { ...BASE_LOUNGE.ogp, twitterHandle: '@abcdefghijklmno' },
      }),
    ).not.toThrow();
    expect(() =>
      renderLoungeOgpMeta({
        ...BASE_LOUNGE,
        ogp: { ...BASE_LOUNGE.ogp, twitterHandle: '@abcdefghijklmnop' },
      }),
    ).toThrow('twitterHandle is invalid');
    expect(() => renderLoungeOgpMeta({ ...BASE_LOUNGE, brandName: '   ' })).toThrow('brandName');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, title: '  ' } }),
    ).toThrow('title');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, title: 'Bad\nTitle' } }),
    ).toThrow('control characters');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, description: '  ' } }),
    ).toThrow('description');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, imageAlt: '  ' } }),
    ).toThrow('imageAlt');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, publicOrigin: '  ' } }),
    ).toThrow('publicOrigin');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, imagePath: '  ' } }),
    ).toThrow('imagePath');
    expect(() =>
      renderLoungeOgpMeta({ ...BASE_LOUNGE, ogp: { ...BASE_LOUNGE.ogp, twitterHandle: '  ' } }),
    ).toThrow('twitterHandle');
  });

  test('fails fast when HTML shell is missing marker, title, or places marker inside title', () => {
    expect(() => injectLoungeOgpHtml('<html><head><title>x</title></head></html>', BASE_LOUNGE)).toThrow(
      LOUNGE_OGP_META_MARKER,
    );
    expect(() =>
      injectLoungeOgpHtml(`<html><head><title>${LOUNGE_OGP_META_MARKER}</title></head></html>`, BASE_LOUNGE),
    ).toThrow(LOUNGE_OGP_META_MARKER);
    expect(() => injectLoungeOgpHtml(`<html><head>${LOUNGE_OGP_META_MARKER}</head></html>`, BASE_LOUNGE)).toThrow(
      '<title>',
    );
    expect(() =>
      injectLoungeOgpHtml(`<html><head><title-custom>x</title-custom>${LOUNGE_OGP_META_MARKER}</head></html>`, BASE_LOUNGE),
    ).toThrow('<title>');
    expect(() =>
      injectLoungeOgpHtml(`<html><head><title/x>Old</title>${LOUNGE_OGP_META_MARKER}</head></html>`, BASE_LOUNGE),
    ).toThrow('<title>');
    expect(() =>
      injectLoungeOgpHtml(`<html><head><title lang="ja"${LOUNGE_OGP_META_MARKER}</head></html>`, BASE_LOUNGE),
    ).toThrow('<title>');
    expect(() =>
      injectLoungeOgpHtml(`<html><head><title>unclosed${LOUNGE_OGP_META_MARKER}</head></html>`, BASE_LOUNGE),
    ).toThrow('<title>');
  });
});
