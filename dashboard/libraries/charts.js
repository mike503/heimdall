/** Tiny SVG helpers for dashboard (no chart library). */

/**
 * Build a 7-day histogram of end-ping outcomes from local runs.
 * @returns {{ labels: string[], success: number[], warn: number[], fail: number[] }}
 */
export function runsByDay(db, { days = 7, now = Math.floor(Date.now() / 1000) } = {}) {
  const labels = [];
  const success = [];
  const warn = [];
  const fail = [];
  const day = 86400;
  const startDay = Math.floor(now / day) - (days - 1);

  for (let i = 0; i < days; i++) {
    const dayStart = (startDay + i) * day;
    const dayEnd = dayStart + day;
    const d = new Date(dayStart * 1000);
    labels.push(`${d.getUTCMonth() + 1}/${d.getUTCDate()}`);
    const rows = db
      .prepare(
        `SELECT outcome, COUNT(*) AS n FROM runs
         WHERE finished_at IS NOT NULL
           AND finished_at >= ? AND finished_at < ?
         GROUP BY outcome`,
      )
      .all(dayStart * 1_000_000, dayEnd * 1_000_000);
    let s = 0;
    let w = 0;
    let f = 0;
    for (const r of rows) {
      if (r.outcome === 'success') s = r.n;
      else if (r.outcome === 'warn') w = r.n;
      else if (r.outcome === 'fail' || r.outcome === 'failure') f = r.n;
      else f += r.n;
    }
    success.push(s);
    warn.push(w);
    fail.push(f);
  }
  return { labels, success, warn, fail };
}

/** Stacked bar chart SVG (success / warn / fail). */
export function stackedBarsSvg({ labels, success, warn, fail }, { width = 420, height = 120 } = {}) {
  const n = labels.length || 1;
  const gap = 6;
  const barW = Math.max(8, (width - gap * (n + 1)) / n);
  const max = Math.max(1, ...success.map((s, i) => s + warn[i] + fail[i]));
  const padTop = 8;
  const padBottom = 22;
  const chartH = height - padTop - padBottom;

  const bars = [];
  for (let i = 0; i < n; i++) {
    const x = gap + i * (barW + gap);
    let y = padTop + chartH;
    const stack = [
      { v: success[i], color: '#2fb344' },
      { v: warn[i], color: '#f59f00' },
      { v: fail[i], color: '#d63939' },
    ];
    for (const part of stack) {
      if (!part.v) continue;
      const h = (part.v / max) * chartH;
      y -= h;
      bars.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${part.color}" rx="2"/>`,
      );
    }
    bars.push(
      `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="10" fill="#626976">${labels[i]}</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Runs by day">${bars.join('')}</svg>`;
}
