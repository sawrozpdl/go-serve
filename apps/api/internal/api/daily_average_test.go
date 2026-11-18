package api

import "testing"

// dailyAverage is the "avg ₹X/day" under the Daily sales chart. It must cover
// every bar drawn — zero days and today included (GitHub #32) — and round to
// the nearest paisa rather than truncating.
func TestDailyAverage(t *testing.T) {
	pts := func(cents ...int64) []DailyPoint {
		out := make([]DailyPoint, len(cents))
		for i, c := range cents {
			out[i] = DailyPoint{Day: "2026-09-01", SalesCents: c}
		}
		return out
	}
	cases := []struct {
		name string
		in   []DailyPoint
		avg  int64
		days int
	}{
		{"empty series", nil, 0, 0},
		{"one bar (the 1st of the month)", pts(1250000), 1250000, 1},
		{"zero days count", pts(900000, 0, 300000), 400000, 3},
		{"half rounds up", pts(1, 2), 2, 2},
		{"below half rounds down", pts(1, 1, 2), 1, 3},
		{"today's partial figure is drawn, so it is averaged", pts(1100000, 1100000, 200000), 800000, 3},
	}
	for _, c := range cases {
		avg, days := dailyAverage(c.in)
		if avg != c.avg || days != c.days {
			t.Errorf("%s: got %d over %d days, want %d over %d", c.name, avg, days, c.avg, c.days)
		}
	}
}
