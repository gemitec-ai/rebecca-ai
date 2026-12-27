import { renderStrictAnnouncementMarkdown } from './announcement-markdown.pipe';

describe('renderStrictAnnouncementMarkdown (lounge-frontend)', () => {
  it('strips forbidden tags, arbitrary div/class/tabindex attrs, and wraps tables with attributes', () => {
    const html = renderStrictAnnouncementMarkdown(
      '<img src="https://evil.example/pixel.png" onerror="alert(1)">' +
        '<form><input type="text"><button>Go</button></form>' +
        '<style>body{display:none}</style>' +
        '<script>alert(1)</script>' +
        '<div class="spoof" tabindex="99">Unwrapped</div>' +
        '<p class="spoof" style="color:red">Safe text</p>' +
        '<table title="Schedule"><tr><th>A</th></tr><tr><td>1</td></tr></table>',
    );
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<style');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('onerror=');
    expect(html).not.toContain('class="spoof"');
    expect(html).not.toContain('tabindex="99"');
    expect(html).toContain('Safe text');
    expect(html).toContain('<div class="announcement-table-wrap" tabindex="0"><table title="Schedule">');
    expect(html).toContain('</table></div>');
  });

  it('permits only https and mailto links and enforces safe target/rel on https links', () => {
    const html = renderStrictAnnouncementMarkdown(
      '[HTTPS](https://example.com) [Mail](mailto:support@example.com) [JS](javascript:alert(1)) [Data](data:text/html,hi)',
    );
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('href="mailto:support@example.com"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:');
  });

  it('shifts heading levels (# -> h3, ## -> h4) and wraps tables in scrollable containers', () => {
    const html = renderStrictAnnouncementMarkdown(
      '# Title\n\n## Subtitle\n\n| A | B |\n| - | - |\n| 1 | 2 |',
    );
    expect(html).toContain('<h3>Title</h3>');
    expect(html).toContain('<h4>Subtitle</h4>');
    expect(html).toContain('<div class="announcement-table-wrap" tabindex="0"><table>');
    expect(html).toContain('</table></div>');
  });

  it('does not corrupt nakaguro bullets inside code blocks', () => {
    const html = renderStrictAnnouncementMarkdown('```\n・keep me verbatim\n```');
    expect(html).toContain('・keep me verbatim');
  });
});
