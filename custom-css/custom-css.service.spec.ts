import { Readable } from 'node:stream';
import {
  BRANDING_CSS,
  CUSTOM_CSS_STYLE_ID,
  CustomCssService,
  DEFAULT_DARK_PALETTE,
  BLANK_FAVICON,
  WORKSPACE_FAVICON,
  LIGHT_THEME_CSS,
  PUBLIC_COPY_PAGE_CSS,
  WORKSPACE_ICON_CSS,
  darkPaletteCss,
} from './custom-css.service';
import { BOARD_CSS } from './board-css';
import { CALENDAR_CSS } from './calendar-css';
import { TIMELINE_CSS } from './timeline-css';

type Hook = (
  request: any,
  reply: any,
  payload: unknown,
) => Promise<unknown>;

function buildService() {
  const hooks: Record<string, Hook> = {};
  const app = {
    addHook: jest.fn((name: string, handler: Hook) => {
      hooks[name] = handler;
    }),
  };
  const adapterHost: any = {
    httpAdapter: { getInstance: () => app },
  };

  return { service: new CustomCssService(adapterHost), app, hooks };
}

function buildReply(contentType = 'text/html; charset=utf-8') {
  const headers: Record<string, string | number> = { 'content-type': contentType };
  const reply: any = {
    getHeader: jest.fn((name: string) => headers[name]),
    header: jest.fn((name: string, value: string | number) => {
      headers[name] = value;
      return reply;
    }),
    removeHeader: jest.fn((name: string) => {
      delete headers[name];
    }),
    headers,
  };
  return reply;
}

describe('CustomCssService', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.EE_HIDE_BRANDING;
    delete process.env.EE_HIDE_PUBLIC_COPY_PAGE;
    delete process.env.EE_HIDE_WORKSPACE_ICON;
    delete process.env.EE_FAVICON;
    delete process.env.EE_LIGHT_THEME;
    delete process.env.EE_TIMELINE_BARS;
    delete process.env.EE_BOARD_CARDS;
    delete process.env.EE_CALENDAR_GRID;
    delete process.env.EE_DARK_PALETTE;
    delete process.env.EE_CUSTOM_CSS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('registers one onSend hook that styles the served shell', async () => {
    const { service, app, hooks } = buildService();
    service.onModuleInit();

    expect(app.addHook).toHaveBeenCalledTimes(1);
    expect(hooks.onSend).toBeDefined();

    const reply = buildReply();
    const html = '<html><head><title>Docmost</title></head><body></body></html>';
    const result = await hooks.onSend({}, reply, html);

    expect(result).toBe(
      `<html><head><title>Docmost</title>${WORKSPACE_FAVICON}<style id="${CUSTOM_CSS_STYLE_ID}">${service.buildCss()}</style></head><body></body></html>`,
    );
    expect(reply.headers['content-length']).toBe(Buffer.byteLength(result as string));
  });

  it('injects into a streamed payload and skips non-HTML responses', async () => {
    const { service, hooks } = buildService();
    service.onModuleInit();

    const streamed = await hooks.onSend(
      {},
      buildReply(),
      Readable.from(['<html><head>', '</head><body></body></html>']),
    );
    expect(streamed).toContain(`id="${CUSTOM_CSS_STYLE_ID}"`);

    const json = { hello: 'world' };
    const untouched = await hooks.onSend({}, buildReply('application/json'), json);
    expect(untouched).toBe(json);
  });

  it('does not inject twice', async () => {
    const { service, hooks } = buildService();
    service.onModuleInit();

    const html = `<html><head><style id="${CUSTOM_CSS_STYLE_ID}"></style></head></html>`;
    const result = await hooks.onSend({}, buildReply(), html);

    expect(result).toBe(html);
  });

  it('leaves HTML without a head element alone', async () => {
    const { service, hooks } = buildService();
    service.onModuleInit();

    const html = '<p>fragment</p>';
    expect(await hooks.onSend({}, buildReply(), html)).toBe(html);
  });

  it('drops the file validators and reports the rewritten length', async () => {
    const { service, hooks } = buildService();
    service.onModuleInit();

    const reply = buildReply();
    reply.headers.etag = 'W/"18d5-1a26dfd49ab"';
    reply.headers['last-modified'] = 'Sun, 13 Dec 2026 06:00:45 GMT';

    await hooks.onSend({}, reply, '<html><head></head></html>');

    expect(reply.removeHeader).toHaveBeenCalledWith('etag');
    expect(reply.removeHeader).toHaveBeenCalledWith('last-modified');
  });

  it('drops the stale length on a HEAD request instead of reporting it', async () => {
    const { service, hooks } = buildService();
    service.onModuleInit();

    const reply = buildReply();
    reply.headers['content-length'] = 100;
    reply.headers.etag = 'W/"abc"';

    // The static handler hands HEAD an empty body for the same document.
    await hooks.onSend({ raw: { method: 'HEAD' } }, reply, Readable.from([]));

    expect(reply.headers['content-length']).toBeUndefined();
    expect(reply.headers.etag).toBeUndefined();
  });

  it('adds operator CSS after the built-in rules', () => {
    process.env.EE_CUSTOM_CSS = '.whatever { color: red; }';

    const { service } = buildService();
    expect(service.buildCss()).toBe(
      [
        BRANDING_CSS,
        PUBLIC_COPY_PAGE_CSS,
        WORKSPACE_ICON_CSS,
        LIGHT_THEME_CSS,
        TIMELINE_CSS,
        BOARD_CSS,
        CALENDAR_CSS,
        darkPaletteCss(DEFAULT_DARK_PALETTE),
        '.whatever { color: red; }',
      ].join('\n'),
    );
  });

  it('swaps the shell favicon links for the workspace icon and leaves the manifest', async () => {
    const { service, hooks } = buildService();
    service.onModuleInit();

    const html =
      '<html><head><link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32x32.png" />' +
      '<link rel="icon" type="image/png" sizes="16x16" href="/icons/favicon-16x16.png" />' +
      '<link rel="manifest" href="/manifest.json" /></head><body></body></html>';
    const result = (await hooks.onSend({}, buildReply(), html)) as string;

    expect(result).not.toContain('favicon-32x32.png');
    expect(result).not.toContain('favicon-16x16.png');
    expect(result).toContain(WORKSPACE_FAVICON);
    expect(result).toContain('<link rel="manifest" href="/manifest.json" />');
  });

  it('keeps the favicon links when the swap is disabled', async () => {
    process.env.EE_FAVICON = 'off';

    const { service, hooks } = buildService();
    service.onModuleInit();

    const html = '<html><head><link rel="icon" href="/icons/favicon-32x32.png" /></head><body></body></html>';
    const result = (await hooks.onSend({}, buildReply(), html)) as string;

    expect(result).toContain('/icons/favicon-32x32.png');
    expect(result).not.toContain('data:,');
  });

  it('serves a blank icon in blank mode and the route in workspace mode', async () => {
    process.env.EE_FAVICON = 'blank';
    const blank = buildService();
    blank.service.onModuleInit();
    const blankHtml = '<html><head><link rel="icon" href="/icons/favicon-32x32.png" /></head></html>';
    const blankResult = (await blank.hooks.onSend({}, buildReply(), blankHtml)) as string;
    expect(blankResult).toContain(BLANK_FAVICON);
    expect(blankResult).not.toContain('/api/ee/favicon');

    delete process.env.EE_FAVICON;
    expect(WORKSPACE_FAVICON).toContain('href="/api/ee/favicon"');
  });

  it('hides the header workspace icon but keeps the switcher', () => {
    expect(WORKSPACE_ICON_CSS).toContain('header.mantine-AppShell-header .mantine-Avatar-root');
    expect(WORKSPACE_ICON_CSS).not.toContain('UnstyledButton');
  });

  it('hides only the public "Copy page" button, not the code block copy action', () => {
    expect(PUBLIC_COPY_PAGE_CSS).toContain('.public-typography .mantine-Button-root');
    expect(PUBLIC_COPY_PAGE_CSS).toContain(':has(.tabler-icon-copy)');
    expect(PUBLIC_COPY_PAGE_CSS).not.toContain('ActionIcon');
    expect(PUBLIC_COPY_PAGE_CSS).not.toContain('codeBlock');
  });

  it('separates headings from body copy and lifts the page header', () => {
    const dark = darkPaletteCss(DEFAULT_DARK_PALETTE);

    expect(dark).toContain('.ProseMirror {\n  color: #bfc9db;');
    expect(dark).toContain('.ProseMirror :is(h1, h2, h3) {\n  color: #e5eaf3;\n  font-weight: 700;');
    expect(dark).toContain('[data-page-header="true"] {');

    expect(LIGHT_THEME_CSS).toContain('.ProseMirror {\n  color: #333a44;');
    expect(LIGHT_THEME_CSS).toContain('.ProseMirror :is(h1, h2, h3) {\n  color: #0f1216;\n  font-weight: 700;');
    expect(LIGHT_THEME_CSS).toContain('font-weight: inherit;');
    expect(LIGHT_THEME_CSS).toContain('[data-page-header="true"] {');
  });

  it('restates the light tokens on a selector that outranks the client', () => {
    expect(LIGHT_THEME_CSS).toContain('html:root[data-mantine-color-scheme="light"] {');
    expect(LIGHT_THEME_CSS).toContain('--dds-canvas: #f6f7f9;');
    expect(LIGHT_THEME_CSS).toContain('--mantine-color-text: #14161a;');
  });

  it('restates the dark tuple with a selector that outranks Mantine', () => {
    const css = darkPaletteCss(DEFAULT_DARK_PALETTE);

    expect(css).toContain('html:root[data-mantine-color-scheme="dark"] {');
    expect(css).toContain('--mantine-color-dark-0: #e5eaf3;');
    expect(css).toContain('--mantine-color-dark-9: #0f1620;');
    expect(css).toContain('--mantine-color-placeholder: #8c99b0;');
  });

  it('takes a custom palette and falls back on a malformed one', () => {
    process.env.EE_DARK_PALETTE = DEFAULT_DARK_PALETTE.map(() => '#123456').join(',');
    expect(buildService().service.buildCss()).toContain('--mantine-color-dark-7: #123456;');

    process.env.EE_DARK_PALETTE = '#123456,#ffffff';
    expect(buildService().service.buildCss()).toContain(
      '--mantine-color-dark-7: #18212c;',
    );
  });

  it('drops the theme rules when they are turned off', () => {
    process.env.EE_DARK_PALETTE = 'off';
    process.env.EE_LIGHT_THEME = 'false';
    process.env.EE_TIMELINE_BARS = 'false';
    process.env.EE_BOARD_CARDS = 'false';
    process.env.EE_CALENDAR_GRID = 'false';
    process.env.EE_HIDE_PUBLIC_COPY_PAGE = 'false';
    process.env.EE_HIDE_WORKSPACE_ICON = 'false';

    const { service } = buildService();
    expect(service.buildCss()).toBe(BRANDING_CSS);
  });

  it('keeps timeline labels inside their bar and leaves the date edges alone', () => {
    // Paint only: the handles and dependency dots stay positioned from the date span.
    expect(TIMELINE_CSS).toContain('html [data-timeline-bar] {');
    expect(TIMELINE_CSS).toContain('--timeline-bar-height: 32px;');
    expect(TIMELINE_CSS).toContain('min-width: max-content;');
    expect(TIMELINE_CSS).toContain('max-width: 100%;');
    // `barLabel_` and `barLabelLayer_` are separate selectors: a hashed layer
    // class name does not contain the label substring.
    expect(TIMELINE_CSS).toContain('html [data-timeline-bar] [class*="barLabelLayer_"] {');
    expect(TIMELINE_CSS).toContain('html [data-timeline-bar] [class*="barLabel_"] {');
    expect('barLabelLayer_l1plc_714').not.toContain('barLabel_');
    const layerRule = TIMELINE_CSS.split('barLabelLayer_"] {')[1].split('}')[0];
    const labelRule = TIMELINE_CSS.split('barLabel_"] {')[1].split('}')[0];
    // The layer joins the bar's flow and clips to it...
    expect(layerRule).toContain('position: static;');
    expect(layerRule).toContain('overflow: clip;');
    // ...while the label keeps the client's sticky pin, so a bar scrolled past
    // its start still shows its label.
    expect(labelRule).toContain('gap: 12px;');
    expect(labelRule).not.toContain('position:');
    expect(TIMELINE_CSS).not.toContain('barHandle');
    expect(TIMELINE_CSS).not.toContain('linkDot');

    expect(buildService().service.buildCss()).toContain(TIMELINE_CSS);
  });

  it('drops the timeline rules when they are turned off', () => {
    process.env.EE_TIMELINE_BARS = 'false';

    expect(buildService().service.buildCss()).not.toContain('[data-timeline-bar]');
  });

  it('tightens the board card without touching the field row alignment', () => {
    // The card is matched by `card_`, which none of its siblings spell.
    expect(BOARD_CSS).toContain('html [class*="card_"] {');
    expect(BOARD_CSS).toContain('gap: 6px;');
    expect(BOARD_CSS).toContain('border-radius: 10px;');
    expect('_cardList_1k2kg_94').not.toContain('card_');
    expect('_cardTitle_1k2kg_131').not.toContain('card_');
    expect('_cardField_1k2kg_142').not.toContain('card_');
    expect('_cardDragging_1k2kg_7').not.toContain('card_');
    // The title leads, and the plain values read quieter than the chips.
    expect(BOARD_CSS).toContain('font-weight: 600;');
    expect(BOARD_CSS).toContain('[class*="cardField_"]');
    // The negative inline margin the client uses to line a chip up with the
    // title is left alone; restating the padding would shift every chip.
    expect(BOARD_CSS).not.toContain('margin-inline');
    expect(BOARD_CSS).not.toContain('padding-inline');
    // `column_` does not match `columnHeader_` or `columnTitleButton_`.
    expect(BOARD_CSS).toContain('html [class*="column_"] {');
    expect('_columnHeader_1k2kg_47').not.toContain('column_');
    expect('_columnTitleButton_1k2kg_79').not.toContain('column_');

    expect(buildService().service.buildCss()).toContain(BOARD_CSS);
  });

  it('drops the board rules when they are turned off', () => {
    process.env.EE_BOARD_CARDS = 'false';

    expect(buildService().service.buildCss()).not.toContain('[class*="card_"]');
  });

  it('frames the month grid and leaves the cell geometry to the library', () => {
    // The library places every cell and event from percentages, so offsets and
    // cell heights are left exactly as they are.
    expect(CALENDAR_CSS).not.toContain('position:');
    expect(CALENDAR_CSS).not.toContain('height: calc');
    expect(CALENDAR_CSS).not.toContain('top:');
    // Only paint, and the chip radius, are restated.
    expect(CALENDAR_CSS).toContain('html .mantine-MonthView-monthView {');
    expect(CALENDAR_CSS).toContain('border-radius: 12px;');
    expect(CALENDAR_CSS).toContain('--event-radius: 6px;');
    expect(CALENDAR_CSS).toContain('text-transform: uppercase;');
    expect(CALENDAR_CSS).toContain("[data-weekend='true']");
    expect(CALENDAR_CSS).toContain("[data-outside='true']");
    // The today cell is the one holding the filled day number.
    expect(CALENDAR_CSS).toContain(
      ':has(.mantine-MonthView-monthViewDayLabel[data-today])',
    );
    // A colour bar on the leading edge is what tells two records apart.
    expect(CALENDAR_CSS).toContain('border-inline-start: 3px solid var(--event-color);');
    // One rule set serves both colour schemes.
    expect(CALENDAR_CSS).toContain('light-dark(');

    expect(buildService().service.buildCss()).toContain(CALENDAR_CSS);
  });

  it('drops the calendar rules when they are turned off', () => {
    process.env.EE_CALENDAR_GRID = 'false';

    expect(buildService().service.buildCss()).not.toContain(
      '.mantine-MonthView-monthView',
    );
  });

  it('registers no hook when there is nothing to inject', () => {
    process.env.EE_HIDE_BRANDING = 'off';
    process.env.EE_HIDE_PUBLIC_COPY_PAGE = 'off';
    process.env.EE_HIDE_WORKSPACE_ICON = 'off';
    process.env.EE_FAVICON = 'off';
    process.env.EE_LIGHT_THEME = 'off';
    process.env.EE_TIMELINE_BARS = 'off';
    process.env.EE_BOARD_CARDS = 'off';
    process.env.EE_CALENDAR_GRID = 'off';
    process.env.EE_DARK_PALETTE = 'off';

    const { service, app } = buildService();
    service.onModuleInit();

    expect(service.buildCss()).toBe('');
    expect(app.addHook).not.toHaveBeenCalled();
  });
});
