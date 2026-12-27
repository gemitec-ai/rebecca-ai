import { Pipe, PipeTransform, inject } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import DOMPurify from 'dompurify';
import { Marked, Renderer } from 'marked';

const ALLOWED_TAGS: string[] = [
  'p',
  'br',
  'strong',
  'em',
  'del',
  'ul',
  'ol',
  'li',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'code',
  'pre',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
];

const FORBID_TAGS: string[] = [
  'script',
  'style',
  'iframe',
  'img',
  'video',
  'audio',
  'svg',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'object',
  'embed',
];

const ALLOWED_ATTR: string[] = [
  'href',
  'title',
  'target',
  'rel',
  'colspan',
  'rowspan',
];

function isAllowedAnnouncementUrl(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (/^mailto:/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Pure Markdown-to-HTML renderer + strict DOMPurify allowlist sanitizer shared in behavior
 * across Private Lounge announcement views and Dashboard Admin live preview.
 */
export function renderStrictAnnouncementMarkdown(raw: string): string {
  const renderer = new Renderer();
  // Shift Markdown heading levels (# -> h3, ## -> h4, ###+ -> h4) so card/modal <h2> remains WCAG-valid.
  renderer.heading = function headingRenderer({ tokens, depth }) {
    const html = this.parser.parseInline(tokens);
    const shifted = Math.min(4, Math.max(3, depth + 2));
    return `<h${shifted}>${html}</h${shifted}>\n`;
  };

  const markedInstance = new Marked({
    gfm: true,
    breaks: true,
    renderer,
  });
  const parsedHtml = markedInstance.parse(raw, { async: false }) as string;

  const hook = (node: Element): void => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (!isAllowedAnnouncementUrl(href)) {
        node.removeAttribute('href');
        node.removeAttribute('target');
        node.removeAttribute('rel');
        return;
      }
      if (/^https:/i.test(href.trim())) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else {
        node.removeAttribute('target');
        node.removeAttribute('rel');
      }
    }
  };

  DOMPurify.addHook('afterSanitizeAttributes', hook);
  let sanitized: string;
  try {
    sanitized = DOMPurify.sanitize(parsedHtml, {
      ALLOWED_TAGS,
      FORBID_TAGS,
      ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    });
  } finally {
    DOMPurify.removeHook('afterSanitizeAttributes');
  }

  // Wrap sanitized <table> blocks in keyboard-scrollable containers for WCAG 1.4.10 mobile reflow.
  return sanitized
    .replace(/<table(\s[^>]*)?>/g, '<div class="announcement-table-wrap" tabindex="0">$&')
    .replace(/<\/table>/g, '</table></div>');
}

/**
 * Pure Angular pipe rendering admin-authored announcement Markdown strictly through
 * the allowlisted DOMPurify sanitizer profile.
 * Never use this exception for untrusted user prompts or LLM outputs.
 */
@Pipe({
  name: 'announcementMarkdown',
  standalone: true,
  pure: true,
})
export class AnnouncementMarkdownPipe implements PipeTransform {
  private readonly sanitizer = inject(DomSanitizer);

  public transform(value: string | null | undefined): SafeHtml {
    if (!value || typeof value !== 'string') {
      return '';
    }
    const safeHtml = renderStrictAnnouncementMarkdown(value);
    return this.sanitizer.bypassSecurityTrustHtml(safeHtml);
  }
}
