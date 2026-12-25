import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { FAVICON_PATH } from '../favicon/favicon.constants';
import { BOARD_CSS } from './board-css';
import { CALENDAR_CSS } from './calendar-css';
import { TIMELINE_CSS } from './timeline-css';

/** Marks the injected tag so a second pass (or a cached shell) is not styled twice. */
export const CUSTOM_CSS_STYLE_ID = 'ee-custom-css';

/**
 * Hides the "Powered by Docmost" footer the public surfaces render. The client
 * carries those footers with no flag to switch them off, so they are removed
 * from the served HTML instead. Class names are CSS-module hashes, so the
 * selectors key off the link target.
 *
 * A footer that only exists to carry the branding goes with it; the public form
 * footer also holds its own disclaimer, so `:not(:has(> * + *))` leaves it and
 * only the link disappears.
 */
export const BRANDING_CSS = `
a[href^="https://docmost.com"],
a[href^="//docmost.com"] {
  display: none !important;
}
footer:has(a[href^="https://docmost.com"]):not(:has(> * + *)) {
  display: none !important;
}
`.trim();

/**
 * Removes the "Copy page" button from the public page header. `.public-typography`
 * is the global class both public shells carry, and the button is the only
 * Mantine Button on those surfaces carrying the copy icon - the code block's
 * copy action is an ActionIcon, so it stays in place.
 */
export const PUBLIC_COPY_PAGE_CSS = `
.public-typography .mantine-Button-root:has(.tabler-icon-copy) {
  display: none !important;
}
`.trim();

/**
 * Drops the workspace icon from the app header, leaving the workspace name and
 * the switcher itself in place. `AppShell.Header` renders a `header` with
 * Mantine's static class, and `CustomAvatar` renders an `Avatar`, so the pair is
 * stable without touching the client.
 */
export const WORKSPACE_ICON_CSS = `
header.mantine-AppShell-header .mantine-Avatar-root {
  display: none !important;
}
`.trim();

/** An icon that renders nothing, for operators who want no mark at all. */
export const BLANK_FAVICON = '<link rel="icon" href="data:," />';

/** The workspace or space icon, served by {@link FaviconController}. */
export const WORKSPACE_FAVICON = `<link rel="icon" href="${FAVICON_PATH}" />`;

export type FaviconMode = 'off' | 'blank' | 'workspace';

/** `EE_FAVICON`: `workspace` (default), `blank`, or `off` to keep the shipped icons. */
export function resolveFaviconMode(value?: string): FaviconMode {
  const raw = (value ?? 'workspace').trim().toLowerCase();
  if (DISABLED_VALUES.has(raw)) return 'off';
  if (raw === 'blank' || raw === 'none' || raw === 'empty') return 'blank';
  return 'workspace';
}
const FAVICON_LINK_RE = /<link[^>]*rel=["'](?:shortcut )?icon["'][^>]*>\s*/gi;

/**
 * Dark shades 0 to 9, from text to the darkest surface, in a cool blue-slate.
 * Mantine resolves the semantic variables (body, text, dimmed, default,
 * borders) from this tuple, so restating it recolours the whole app in dark.
 *
 * Measured on the resulting surfaces: text 13.5:1 on the body, dimmed 5.6:1 on
 * a panel and 6.4:1 on the body, placeholder 5.0:1, borders 1.9:1. The palette
 * stays dark and near-neutral (hue 213, ~45% saturation) with just enough blue
 * in it to read as a cool slate rather than grey.
 */
export const DEFAULT_DARK_PALETTE: readonly string[] = [
  '#e5eaf3',
  '#bfc9db',
  '#97a3b8',
  '#8c99b0',
  '#3f4c60',
  '#2b3746',
  '#202b38',
  '#18212c',
  '#131b25',
  '#0f1620',
];

/**
 * Light scheme. The client keeps its colours in `--dds-*` tokens and repeats a
 * few of them as literal values in Mantine's semantic variables, so a light
 * change has to restate both. Surfaces sit a step lighter than the shipped
 * `#f3f4f6` canvas, lines are softer, and hovers are gentler.
 */
export const LIGHT_THEME_CSS = `
html:root[data-mantine-color-scheme="light"] {
  --dds-canvas: #f6f7f9;
  --dds-panel: #ffffff;
  --dds-surface-subtle: #fbfbfc;
  --dds-line-section: #e9ebef;
  --dds-line-row: #eef0f3;
  --dds-line-header: #eceef1;
  --dds-field-border: #cfd3d9;
  --dds-button-border: #e3e6ea;
  --dds-hover-ghost: #f2f4f7;
  --dds-hover-secondary: #f8f9fb;
  --dds-text: #14161a;
  --dds-text-secondary: #5a6068;
  --dds-text-tertiary: #6a7079;
  --dds-readonly-bg: #f7f8fa;
  --dds-readonly-border: #e9ebef;
  --dds-readonly-text: #5a6068;
  --dds-disabled-bg: #edeff2;
  --dds-switch-off: #c6cad1;
  /* The client repeats these as literals rather than referencing --dds-*. */
  --mantine-color-text: #14161a;
  --mantine-color-dimmed: #5a6068;
  --mantine-color-placeholder: #6a7079;
  --mantine-color-default-border: #e3e6ea;
  --mantine-color-default-hover: #f8f9fb;
}
/* Headings read stronger than body copy, and the fixed page header gets a
   hairline instead of blending into the page. */
html:root[data-mantine-color-scheme="light"] .ProseMirror {
  color: #333a44;
}
html:root[data-mantine-color-scheme="light"] .ProseMirror :is(h1, h2, h3) {
  color: #0f1216;
  font-weight: 700;
}
html:root[data-mantine-color-scheme="light"] .ProseMirror :is(h4, h5, h6) {
  color: #0f1216;
  font-weight: 600;
}
html:root[data-mantine-color-scheme="light"] .ProseMirror :is(h1, h2, h3, h4, h5, h6) :is(strong, b) {
  font-weight: inherit;
}
html:root[data-mantine-color-scheme="light"] [data-page-header="true"] {
  box-shadow: inset 0 -1px 0 #e3e6ea;
}
`.trim();

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DISABLED_VALUES = new Set(['false', '0', 'off', 'no', 'default']);

/** `:root[data-mantine-color-scheme="dark"]` from Mantine, outranked by one type selector. */
const DARK_SELECTOR = 'html:root[data-mantine-color-scheme="dark"]';

export function darkPaletteCss(palette: readonly string[]): string {
  const shades = palette
    .map((color, index) => `  --mantine-color-dark-${index}: ${color};`)
    .join('\n');

  const [shade0, shade1, , shade3, shade4, , , , shade8, shade9] = palette;

  return `
${DARK_SELECTOR} {
${shades}
  /* The client's resolver restates these two outside the tuple. */
  --mantine-color-placeholder: ${shade3};
  --mantine-color-dark-light-color: ${shade1};
}
/* Headings read brighter than body copy, and the fixed page header becomes
   its own band above the page. */
${DARK_SELECTOR} .ProseMirror {
  color: ${shade1};
}
${DARK_SELECTOR} .ProseMirror :is(h1, h2, h3) {
  color: ${shade0};
  font-weight: 700;
}
${DARK_SELECTOR} .ProseMirror :is(h4, h5, h6) {
  color: ${shade0};
  font-weight: 600;
}
${DARK_SELECTOR} .ProseMirror :is(h1, h2, h3, h4, h5, h6) :is(strong, b) {
  font-weight: inherit;
}
${DARK_SELECTOR} [data-page-header="true"] {
  background-color: ${shade8};
  box-shadow: inset 0 -1px 0 ${shade4};
}
/* The shell paints this before React mounts, from hexes in index.html. */
${DARK_SELECTOR} #root[data-document-entry]:empty {
  background: ${shade8};
  border-block-start-color: ${shade9};
}
@media (min-width: 48em) {
  ${DARK_SELECTOR} #root[data-document-entry]:empty {
    border-inline-start-color: ${shade9};
  }
}
`.trim();
}

/**
 * Injects a stylesheet into every HTML document the server ships. Only the
 * shell Nest serves is affected: when the client is served by Vite or another
 * host, that host's HTML is untouched.
 *
 * `EE_HIDE_BRANDING` (default on) adds {@link BRANDING_CSS},
 * `EE_HIDE_PUBLIC_COPY_PAGE` (default on) {@link PUBLIC_COPY_PAGE_CSS},
 * `EE_HIDE_WORKSPACE_ICON` (default on) {@link WORKSPACE_ICON_CSS},
 * `EE_FAVICON` (`workspace` by default) swaps the shell's icon links for the
 * workspace or space icon, or `blank` for no mark at all,
 * `EE_LIGHT_THEME` (default on) {@link LIGHT_THEME_CSS},
 * `EE_TIMELINE_BARS` (default on) {@link TIMELINE_CSS},
 * `EE_BOARD_CARDS` (default on) {@link BOARD_CSS},
 * `EE_CALENDAR_GRID` (default on) {@link CALENDAR_CSS},
 * `EE_DARK_PALETTE` sets the dark shades, and `EE_CUSTOM_CSS` appends raw CSS.
 * With all of them off no hook is registered.
 */
@Injectable()
export class CustomCssService implements OnModuleInit {
  private readonly logger = new Logger(CustomCssService.name);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  onModuleInit(): void {
    const css = this.buildCss();
    const faviconMode = resolveFaviconMode(process.env.EE_FAVICON);
    if (!css && faviconMode === 'off') return;

    const app = this.httpAdapterHost.httpAdapter?.getInstance?.();
    if (!app?.addHook) {
      this.logger.warn('No Fastify instance; custom CSS was not injected');
      return;
    }

    const faviconTag =
      faviconMode === 'blank'
        ? BLANK_FAVICON
        : faviconMode === 'workspace'
          ? WORKSPACE_FAVICON
          : '';
    const headFragment = `${faviconTag}${
      css ? `<style id="${CUSTOM_CSS_STYLE_ID}">${css}</style>` : ''
    }`;
    const replacesFavicon = faviconMode !== 'off';
    app.addHook(
      'onSend',
      async (request: any, reply: any, payload: unknown) => {
        return this.inject(request, reply, payload, headFragment, replacesFavicon);
      },
    );
    this.logger.log('Injecting EE custom CSS into served HTML');
  }

  /** The stylesheet source: the built-in rules, then any operator CSS. */
  buildCss(): string {
    const parts: string[] = [];
    if (this.isEnabled('EE_HIDE_BRANDING')) parts.push(BRANDING_CSS);
    if (this.isEnabled('EE_HIDE_PUBLIC_COPY_PAGE')) parts.push(PUBLIC_COPY_PAGE_CSS);
    if (this.isEnabled('EE_HIDE_WORKSPACE_ICON')) parts.push(WORKSPACE_ICON_CSS);
    if (this.isEnabled('EE_LIGHT_THEME')) parts.push(LIGHT_THEME_CSS);
    if (this.isEnabled('EE_TIMELINE_BARS')) parts.push(TIMELINE_CSS);
    if (this.isEnabled('EE_BOARD_CARDS')) parts.push(BOARD_CSS);
    if (this.isEnabled('EE_CALENDAR_GRID')) parts.push(CALENDAR_CSS);

    const palette = this.resolveDarkPalette();
    if (palette) parts.push(darkPaletteCss(palette));

    const extra = (process.env.EE_CUSTOM_CSS ?? '').trim();
    if (extra) parts.push(extra);

    return parts.join('\n');
  }

  private isEnabled(variable: string): boolean {
    const value = (process.env[variable] ?? 'true').trim().toLowerCase();
    return !DISABLED_VALUES.has(value);
  }

  /**
   * `EE_DARK_PALETTE` accepts ten comma-separated hex shades (dark-0 to dark-9);
   * unset means {@link DEFAULT_DARK_PALETTE}, and `off` drops the dark rules.
   */
  private resolveDarkPalette(): readonly string[] | null {
    const raw = (process.env.EE_DARK_PALETTE ?? '').trim();
    if (!raw) return DEFAULT_DARK_PALETTE;
    if (DISABLED_VALUES.has(raw.toLowerCase())) return null;

    const shades = raw.split(',').map((shade) => shade.trim());
    if (shades.length !== 10 || !shades.every((shade) => HEX_COLOR_RE.test(shade))) {
      this.logger.warn(
        'EE_DARK_PALETTE needs ten comma-separated hex colours; using the default palette',
      );
      return DEFAULT_DARK_PALETTE;
    }
    return shades;
  }

  private async inject(
    request: any,
    reply: any,
    payload: unknown,
    headFragment: string,
    hideFavicon: boolean,
  ): Promise<unknown> {
    const contentType = String(reply?.getHeader?.('content-type') ?? '');
    if (!contentType.includes('text/html')) return payload;

    const html = await this.payloadToHtml(payload);

    // A HEAD request hands over an empty body, and the length it would return
    // depends on how many favicon links the document has, so the stale length is
    // dropped rather than wrong: no body is sent, so framing is unaffected.
    if (html === null || html === '') {
      const method = request?.raw?.method ?? request?.method;
      if (method === 'HEAD') {
        this.dropSourceLength(reply);
        this.dropSourceValidators(reply);
      }
      return payload;
    }

    const styled = html.includes(CUSTOM_CSS_STYLE_ID);
    const hasFaviconLinks = FAVICON_LINK_RE.test(html);
    FAVICON_LINK_RE.lastIndex = 0;
    if (!html.includes('</head>')) return html;
    if (styled && !(hideFavicon && hasFaviconLinks)) return html;

    const stripped = hideFavicon ? html.replace(FAVICON_LINK_RE, '') : html;
    const injected = styled
      ? stripped
      : stripped.replace('</head>', `${headFragment}</head>`);
    reply.header?.('content-length', Buffer.byteLength(injected));
    this.dropSourceValidators(reply);
    return injected;
  }

  /** The static handler writes the file length on both stores. */
  private dropSourceLength(reply: any): void {
    reply.removeHeader?.('content-length');
    reply.raw?.removeHeader?.('content-length');
  }

  /**
   * The etag and last-modified describe the file on disk, not the styled body,
   * so a conditional request would revalidate against the wrong bytes. Both
   * stores are cleared: fastify-static writes some headers on the raw response.
   */
  private dropSourceValidators(reply: any): void {
    for (const name of ['etag', 'last-modified']) {
      reply.removeHeader?.(name);
      reply.raw?.removeHeader?.(name);
    }
  }

  /**
   * The app shell is streamed from disk, so the payload is a Readable; the
   * injected SEO documents arrive as a string.
   */
  private async payloadToHtml(payload: unknown): Promise<string | null> {
    if (typeof payload === 'string') return payload;
    if (Buffer.isBuffer(payload)) return payload.toString('utf8');

    const stream = payload as AsyncIterable<Buffer | string> | null;
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
      return null;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
