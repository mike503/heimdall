/** Tiny SVG helpers for the dashboard (no chart library). */

/**
 * Daily histogram of run outcomes (UTC days).
 * @returns {{ labels: string[], success: number[], warn: number[], fail: number[] }}
 */
export function runsByDay(db, { days = 7, now = Math.floor(Date.now() / 1000) } = {}) {
  const dayUs = 86_400 * 1_000_000;
  const startDay = Math.floor(now / 86_400) - (days - 1);
  const series = {
    labels: Array.from({ length: days }, (_, i) => {
      const d = new Date((startDay + i) * 86_400_000);
      return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    }),
    success: new Array(days).fill(0),
    warn: new Array(days).fill(0),
    fail: new Array(days).fill(0),
  };
  const rows = db
    .prepare(
      `SELECT CAST(finished_at / ${dayUs} AS INTEGER) AS day, outcome, COUNT(*) AS n
       FROM runs WHERE finished_at >= ? GROUP BY day, outcome`,
    )
    .all(startDay * dayUs);
  for (const r of rows) {
    const i = r.day - startDay;
    if (i < 0 || i >= days) continue;
    const bucket = r.outcome === 'success' ? 'success' : r.outcome === 'warn' ? 'warn' : 'fail';
    series[bucket][i] += r.n;
  }
  return series;
}

/** Stacked bar chart SVG (success / warn / fail). */
export function stackedBarsSvg({ labels, success, warn, fail }, { width = 420, height = 120 } = {}) {
  const n = labels.length || 1;
  const gap = 6;
  const barW = Math.max(8, (width - gap * (n + 1)) / n);
  const max = Math.max(1, ...success.map((s, i) => s + warn[i] + fail[i]));
  const padTop = 8;
  const chartH = height - padTop - 22;

  const bars = [];
  for (let i = 0; i < n; i++) {
    const x = gap + i * (barW + gap);
    let y = padTop + chartH;
    const stack = [
      { v: success[i], color: '#2fb344', label: 'success' },
      { v: warn[i], color: '#f59f00', label: 'warn' },
      { v: fail[i], color: '#d63939', label: 'fail' },
    ];
    for (const part of stack) {
      if (!part.v) continue;
      const h = (part.v / max) * chartH;
      y -= h;
      bars.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${part.color}" rx="2"><title>${labels[i]}: ${part.v} ${part.label}</title></rect>`,
      );
    }
    bars.push(
      `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="10" fill="#626976">${labels[i]}</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Runs by day">${bars.join('')}</svg>`;
}
