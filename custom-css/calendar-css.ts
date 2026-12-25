/**
 * Calendar view styling.
 *
 * The client draws the month grid with @mantine/schedule and layers its own
 * day-cell rules on top. What ships is legible but flat: every cell carries the
 * same 1px grey border, so the grid reads as a stack of doubled rules; the
 * weekday headings are body copy rather than headings; weekend and
 * out-of-month days differ only in text colour; and the event chips are the
 * library's default 4px-radius block of tint, indistinct from the "+N more"
 * line under them.
 *
 * These rules give the grid a frame and a rhythm: a rounded panel around the
 * whole month, one hairline between cells, small uppercase weekday headings, a
 * tinted weekend, a dimmed out-of-month day, the today column picked out in the
 * primary shade, and event chips that lift with a colour bar on their leading
 * edge so a day with several records stays countable.
 *
 * The schedule stylesheet is imported as a CSS layer, so these unlayered rules
 * win on their own; the `html` prefix keeps them ahead of the client's own
 * module CSS, which lands in the head later.
 *
 * Only paint is touched: the library positions every cell and event from
 * percentages and its own CSS variables, so `--event-radius` is restated but
 * `top`, `left`, `width` and `height` are left exactly as they are.
 */
export const CALENDAR_CSS = `
html .mantine-MonthView-monthView {
  border: 1px solid light-dark(#eceff3, var(--mantine-color-dark-4));
  border-radius: 12px;
  overflow: hidden;
  background-color: light-dark(#ffffff, var(--mantine-color-dark-6));
}
html .mantine-MonthView-monthViewWeekdays {
  border-bottom: 1px solid light-dark(#eceff3, var(--mantine-color-dark-4));
}
html .mantine-MonthView-monthViewWeekday {
  padding: 8px 0;
  font-size: calc(0.6875rem * var(--mantine-scale));
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--mantine-color-dimmed);
}
/* One hairline between cells: the library paints a 1px border on every cell,
   so the colour, not the width, is what keeps the grid from reading heavy. */
html .mantine-MonthView-monthViewDay {
  padding: 6px;
  border-color: light-dark(#eef1f4, var(--mantine-color-dark-4));
  background-color: light-dark(#ffffff, var(--mantine-color-dark-6));
}
html .mantine-MonthView-monthViewDay[data-weekend='true'] {
  background-color: light-dark(#fafbfd, var(--mantine-color-dark-7));
}
html .mantine-MonthView-monthViewDay[data-outside='true'] {
  background-color: light-dark(#fcfcfd, var(--mantine-color-dark-8));
}
html .mantine-MonthView-monthViewDay[data-outside='true'] .mantine-MonthView-monthViewDayLabel {
  color: light-dark(#b7bec7, var(--mantine-color-dark-2));
}
@media (hover: hover) {
  html .mantine-MonthView-monthViewDay:hover {
    background-color: light-dark(#f5f7fa, var(--mantine-color-dark-5));
  }
}
/* The today column keeps its filled day number and gains a tinted cell. */
html .mantine-MonthView-monthViewDay:has(.mantine-MonthView-monthViewDayLabel[data-today]) {
  background-color: light-dark(var(--mantine-primary-color-0), var(--mantine-color-dark-5));
}
html .mantine-MonthView-monthViewDayLabel {
  width: calc(1.5rem * var(--mantine-scale));
  font-size: calc(0.75rem * var(--mantine-scale));
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: light-dark(#41474f, var(--mantine-color-dark-1));
}
html .mantine-MonthView-monthViewDayLabel[data-today] {
  font-weight: 700;
}
/* Chips: a colour bar on the leading edge, so a day reads as a list of
   records rather than one block of blue. */
html .mantine-ScheduleEvent-event {
  --event-radius: 6px;
  border-inline-start: 3px solid var(--event-color);
  border-radius: 6px;
  overflow: hidden;
  transition: box-shadow 120ms ease;
}
html .mantine-ScheduleEvent-event .mantine-ScheduleEvent-eventInner {
  font-size: calc(0.75rem * var(--mantine-scale));
  font-weight: 500;
  padding-inline: 7px;
  border-radius: 6px;
}
@media (hover: hover) {
  html .mantine-ScheduleEvent-event:hover {
    box-shadow: 0 1px 3px rgba(16, 24, 40, 0.14);
  }
}
/* Week layout: the same frame and hairline, with headings small enough that
   the day numbers lead, and an all-day band that reads as its own strip. */
html .mantine-WeekView-weekView {
  border: 1px solid light-dark(#eceff3, var(--mantine-color-dark-4));
  border-radius: 12px;
  overflow: hidden;
  background-color: light-dark(#ffffff, var(--mantine-color-dark-6));
}
html .mantine-WeekView-weekViewHeader {
  border-bottom: 1px solid light-dark(#eceff3, var(--mantine-color-dark-4));
}
html .mantine-WeekView-weekViewDayWeekday {
  font-size: calc(0.6875rem * var(--mantine-scale));
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--mantine-color-dimmed);
}
html .mantine-WeekView-weekViewDayNumber {
  font-size: calc(0.9375rem * var(--mantine-scale));
  font-weight: 600;
  color: light-dark(#41474f, var(--mantine-color-dark-1));
}
html .mantine-WeekView-weekViewDay[data-weekend='true'] {
  background-color: light-dark(#fafbfd, var(--mantine-color-dark-7));
}
html .mantine-WeekView-weekViewDaySlot {
  border-color: light-dark(#f1f3f6, var(--mantine-color-dark-4));
}
html .mantine-WeekView-weekViewSlotLabel {
  padding-block: 2px;
  font-size: calc(0.6875rem * var(--mantine-scale));
  font-variant-numeric: tabular-nums;
  color: var(--mantine-color-dimmed);
}
html .mantine-WeekView-weekViewAllDaySlots {
  background-color: light-dark(#fbfcfd, var(--mantine-color-dark-7));
  border-bottom: 1px solid light-dark(#eceff3, var(--mantine-color-dark-4));
}
html .mantine-WeekView-weekViewAllDaySlotsLabel {
  font-size: calc(0.6875rem * var(--mantine-scale));
  font-weight: 500;
  color: var(--mantine-color-dimmed);
}
html .mantine-WeekView-currentTimeIndicatorTimeBubble {
  font-size: calc(0.625rem * var(--mantine-scale));
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
html .mantine-MoreEvents-moreEventsButton {
  justify-content: flex-start;
  padding-inline: 7px;
  border-radius: 4px;
  font-size: calc(0.6875rem * var(--mantine-scale));
  font-weight: 500;
  color: var(--mantine-color-dimmed);
}
@media (hover: hover) {
  html .mantine-MoreEvents-moreEventsButton:hover {
    color: var(--mantine-primary-color-filled);
    background-color: light-dark(#f3f5f8, var(--mantine-color-dark-5));
  }
}
`.trim();
