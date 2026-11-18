// Helpers for the Dashboard's Daily sales chart.
//
// WHAT THE CHART DRAWS is decided by the API (reports.go GetDashboard), one rule
// for every range (GitHub #32):
//
//   single date (Today, Yesterday, a one-day pick) → month to date: the 1st of
//                                                   that date's month through it
//   from–to range (7 days, 30 days, custom, …)     → exactly the range picked
//
// THE AVERAGE ("avg ₹X/day", and the dashed line) also comes from the API —
// `daily_avg_cents` over `daily_days` — and is the mean of every bar drawn:
// zero-sales days count, and so does today while it is still trading. Web,
// mobile and the PDF report all read that one figure, so they cannot drift.
//
// History, so nobody re-litigates it blind: this file used to compute the
// average itself and leave the unfinished today out, and for a while a single
// date charted the trailing week instead of the month so far. Both departed
// from the issue's acceptance criteria and failed QA; the issue's rule is the
// rule.

/**
 * The café's calendar day for an instant — not the browser's, and emphatically
 * not UTC. A café in Kathmandu (UTC+05:45) that closes at 22:00 local is
 * already on tomorrow's UTC date, so a UTC day key marks the wrong bar "today".
 *
 * `en-CA` is used because its short date format is already YYYY-MM-DD, which is
 * the same shape the API's `daily[].day` keys use — no reformatting, and no
 * month/day ambiguity to get backwards.
 */
export function isoDayInTz(ts: string | Date, timeZone?: string): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  if (!timeZone) {
    // No tenant timezone to hand — fall back to the browser's local calendar,
    // which is right for the overwhelmingly common case of staff standing in
    // the café. Never toISOString(): that is UTC.
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    // An unknown IANA zone must not take the dashboard down with it.
    return isoDayInTz(d, undefined);
  }
}

/**
 * The span the Daily sales chart draws, for its header: "Sep 1 – Sep 27", or
 * "Sep 27" for a single bar. Takes the first and last bucket keys, so it names
 * exactly the bars on screen rather than re-deriving the window.
 */
export function chartPeriodLabel(first: string | undefined, last: string | undefined): string {
  if (!first || !last) return '';
  const f = new Date(`${first}T00:00:00`);
  const l = new Date(`${last}T00:00:00`);
  if (Number.isNaN(f.getTime()) || Number.isNaN(l.getTime())) return '';
  const fmt = (d: Date, withYear: boolean) =>
    d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
    });
  if (first === last) return fmt(f, false);
  // A range crossing a year boundary is ambiguous without the years.
  const crossesYear = f.getFullYear() !== l.getFullYear();
  return `${fmt(f, crossesYear)} – ${fmt(l, crossesYear)}`;
}

/** "over 18 days" — the basis printed beside the average, so the figure always
 *  says what it was taken over. The span itself is the chart's period label. */
export function dailyAverageCaption(days: number): string {
  if (days <= 0) return 'no days in this range';
  return `over ${days} day${days === 1 ? '' : 's'}`;
}
