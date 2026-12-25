/**
 * Board (Kanban) view styling.
 *
 * The client packs a card as a title plus one row per visible field, with the
 * row gap and the title weight of a dense list. On a board that reads as a
 * stack of loose pills: the title does not stand out from the fields, the
 * chips float a few pixels too far apart, and the date competes with them.
 *
 * These rules tighten the card to the proportions the design asks for: a
 * slightly larger, stronger title, fields six pixels apart, the card on a
 * hairline border with a soft shadow so it lifts off the column, and the
 * read-only values (a number, a date) a step smaller and dimmer so the chips
 * lead. The column keeps a wider radius to match.
 *
 * The client's class names are CSS-module hashes, so the selectors key off the
 * readable name segment the bundler keeps. `card_` matches neither
 * `cardList_`, `cardTitle_`, `cardField_`, nor `cardDragging_`, and `column_`
 * matches neither `columnHeader_` nor `columnTitleButton_`.
 *
 * Only paint and spacing are touched: the card stays a button, and the field
 * rows keep the negative inline margin the client gives them, so a chip still
 * lines up with the title above it.
 */
export const BOARD_CSS = `
html [class*="column_"] {
  border-radius: 12px;
}
html [class*="column_"] [class*="columnHeader_"] {
  border-top-left-radius: 12px;
  border-top-right-radius: 12px;
  padding: 10px 12px 6px;
}
html [class*="column_"] [class*="columnHeader_"] [class*="count_"] {
  font-size: calc(0.8125rem * var(--mantine-scale));
}
html [class*="column_"] [class*="cardList_"] {
  gap: 8px;
  padding: 4px 8px 10px;
}
html [class*="card_"] {
  gap: 6px;
  border-radius: 10px;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.05);
}
html [class*="card_"] [class*="cardTitle_"] {
  font-size: calc(0.9375rem * var(--mantine-scale));
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: -0.005em;
  color: var(--dds-text, var(--mantine-color-text));
}
/* A read-only value - a number, a date - reads a step quieter than a chip. */
html [class*="card_"] [class*="cardField_"] :is(.mantine-Text-root, .mantine-Text-root > span) {
  font-size: calc(0.8125rem * var(--mantine-scale));
  line-height: 1.25;
}
`.trim();
