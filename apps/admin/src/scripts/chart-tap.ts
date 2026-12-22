/**
 * The dashboard's charts on touch screens (ColumnChart.astro): a tapped
 * column shows its label and value, until another is tapped. With a mouse,
 * CSS :hover does it alone, so a mouse only clears what a tap left.
 */
for (const chart of document.querySelectorAll('.chart svg')) {
  chart.addEventListener('pointerover', (event) => {
    const { pointerType, target } = event as PointerEvent;
    const column =
      pointerType !== 'mouse' && target instanceof Element ? target.closest('.chart-col') : null;
    // A tap between columns and labels changes nothing.
    if (!column && pointerType !== 'mouse') return;
    for (const shown of chart.querySelectorAll('.chart-col.is-shown'))
      shown.classList.remove('is-shown');
    column?.classList.add('is-shown');
  });
}

export {};
