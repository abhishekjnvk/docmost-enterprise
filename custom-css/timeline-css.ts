/**
 * Timeline view styling.
 *
 * The client draws one bar per row across the row's date span and lays the
 * title and the view's visible property pills out in a label layer that is
 * absolutely positioned and allowed to run well past the bar's right edge. On
 * a short task the pills therefore spill over the empty grid and read as if
 * they belonged to no bar at all.
 *
 * These rules keep the label inside the bar: the layer becomes part of the
 * bar's own box, so the bar grows to the label (`min-width: max-content`) and
 * trims anything that still does not fit. Bars keep their date span as the
 * minimum they occupy, and the roomier proportions match the design.
 *
 * The client's class names are CSS-module hashes, so the selectors key off the
 * readable name segment the bundler keeps. The layer is matched by
 * `barLabelLayer_`, a string `barLabel_` does not contain.
 *
 * Only paint and box sizing are touched. Resizing stays correct because the
 * client turns a drag into a day *delta* from where the pointer went down, so
 * the end handle sitting on the bar's visual edge rather than on the date edge
 * moves the end date by the distance dragged.
 */
export const TIMELINE_CSS = `
/* The timeline stylesheet is a lazily loaded chunk, so it lands in the head
   after this one and a bare attribute selector ties with it. The extra type
   selector settles the order, the way the light and dark themes do. */
html [data-timeline-bar] {
  /* The client centres the bar in the row from this variable. */
  --timeline-bar-height: 32px;
  /* Grow to the label so the title and pills sit inside the bar... */
  min-width: max-content;
  /* ...but never past the end of the canvas. */
  max-width: 100%;
  border-radius: 10px;
}
html [data-timeline-bar] [class*="barLabelLayer_"] {
  /* In the bar's flow, so its label contributes width to the bar. */
  position: static;
  width: auto;
  height: 100%;
  overflow: clip;
}
html [data-timeline-bar] [class*="barLabel_"] {
  /* The client keeps this sticky, so a bar scrolled past its start still shows
     its label: the layer above clips it at the bar's edge. */
  gap: 12px;
  margin: 0;
  padding: 0 10px;
}
html [data-timeline-bar] [class*="barTitle_"] {
  font-size: calc(0.9375rem * var(--mantine-scale));
}
`.trim();
