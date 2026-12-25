import { AbsoluteFill } from 'remotion';
import { Box, C, F, Film, Hook, Line, Paper, PrintOut, lerp, mix, useScore } from '../../src/kit';
import score from './score.json';

/* The connection is a wire. Dockets ride it from the phone to the kitchen rail;
 * when it breaks they wait at the break, and when it joins they go, once each. */
const RAIL = 650;
const PHONE = 990;
const ITEMS = [
  { id: 'a', name: 'Chicken Momo', n: 2, x: 75 },
  { id: 'b', name: 'Veg Thukpa', n: 1, x: 391 },
  { id: 'c', name: 'Espresso', n: 3, x: 707 },
];
const W = 298;
const H = 220;

const Docket = ({ id, n, name }: { id: string; n: number; name: string }) => (
  <Paper w={W} h={H} seed={n + 3}>
    <Box x={26} y={22} w={W - 50}><span data-umd-text={`docket-${id}-n`} style={{ fontFamily: F.mono, fontWeight: 700, fontSize: 76, lineHeight: 1 }}>{n}×</span></Box>
    <Box x={26} y={118} w={W - 40}><span data-umd-text={`docket-${id}`} style={{ fontWeight: 650, fontSize: 54, whiteSpace: 'nowrap' }}>{name.split(' ').at(-1)}</span></Box>
  </Paper>
);

export const Net = () => {
  const { p, since, on } = useScore(score);
  const cut = p('snap');
  const join = p('join');
  const broken = cut * (1 - join);
  const swing = Math.exp(-Math.max(0, since('snap')) / 16) * Math.cos(Math.max(0, since('snap')) / 3.6);
  const dark = broken;
  const text = join > 0.5 || cut < 0.5 ? C.ink : C.paper;
  const mid = (RAIL + PHONE) / 2;
  const topEnd = { x: 540 - broken * (120 + 90 * swing), y: lerp(mid, mid - 40, broken) };
  const lowEnd = { x: 540 + broken * (210 + 60 * swing), y: lerp(mid, PHONE - 46, broken) };
  const first = p('first');
  return (
    <Film id="net">
      <AbsoluteFill style={{ background: C.amber }} />
      <AbsoluteFill style={{ background: C.night, clipPath: join > 0 ? `inset(0 0 ${join * 100}% 0)` : `circle(${cut * 1500}px at 540px ${mid}px)` }} />

      <Hook id="hook-gone" y={226} size={205} p={p('hook-gone')} out={p('gone-out')} color={on('snap') ? C.paper : C.ink}>नेट गयो।</Hook>
      <Hook id="hook-on" y={226} size={124} p={p('hook-on')} out={p('on-out')} color={C.paper}>अर्डर रोकिएन।</Hook>
      <Line id="say-on" y={445} size={70} font={F.sans} weight={540} color={C.paper} p={p('say-on')} out={p('on-out')}>Open tabs keep taking items.</Line>
      <Line id="back-1" y={240} size={128} p={p('back')}>Back online.</Line>
      <Line id="back-2" y={410} size={78} color={C.brown} p={p('back', 28)}>Every order, sent once.</Line>

      {/* the kitchen's rail */}
      <Box x={0} y={RAIL - 26} w={1080} h={26} style={{ background: text, opacity: dark > 0.5 ? 0.5 : 1 }} />
      <svg width={1080} height={1920} style={{ position: 'absolute', pointerEvents: 'none' }}>
        <path d={`M540 ${RAIL} Q ${540 + broken * 30 * swing} ${(RAIL + topEnd.y) / 2} ${topEnd.x} ${topEnd.y}`} stroke={text} strokeWidth={9} fill="none" strokeLinecap="round" />
        <path d={`M540 ${PHONE + 20} Q ${540 + broken * 40} ${PHONE - 30 - broken * 90} ${lowEnd.x} ${lowEnd.y}`} stroke={text} strokeWidth={9} fill="none" strokeLinecap="round" />
      </svg>

      {/* one docket got through before the wire went */}
      {first > 0 && first < 1 && (
        <Box x={540 - W / 2} y={lerp(PHONE - 60, RAIL - 40, first)} w={W} h={H} style={{ transform: 'scale(.9)', opacity: mix(first, [0, 0.1, 0.9, 1], [0, 1, 1, 0]) }}>
          <Docket id="z" n={1} name="Mocha" />
        </Box>
      )}
      {ITEMS.map((it, i) => {
        const up = p(`tap-${it.id}`, 7);
        const go = p(`send-${it.id}`);
        if (up <= 0) return null;
        const wait = { x: 132 + i * 258, y: 740 - (i % 2) * 14 };
        const x = lerp(lerp(385, wait.x, up), it.x, go);
        const y = lerp(lerp(PHONE + 60, wait.y, up), RAIL + 6, go);
        const sway = go >= 1 ? Math.sin(since(`send-${it.id}`) / 5) * 5 * Math.exp(-since(`send-${it.id}`) / 26) : 0;
        const nod = go <= 0 ? Math.sin(since(`tap-${it.id}`) / 17 + i) * 1.6 : 0;
        return (
          <Box key={it.id} x={x} y={y} w={W} h={H} style={{ transformOrigin: '50% 0', transform: `rotate(${(i - 1) * 5 * (1 - go) + sway + nod}deg) scale(${lerp(0.78, 1, go)})` }}>
            <Docket id={it.id} n={it.n} name={it.name} />
          </Box>
        );
      })}

      {/* the waiter's phone, open on a table that already has a tab */}
      <Box x={130} y={PHONE} w={820} h={1000} style={{ background: C.ink, borderRadius: 86, boxShadow: `0 0 0 5px ${dark > 0.5 ? '#4a4252' : C.ink}, 0 40px 70px rgba(40,25,5,.35)` }}>
        <Box x={24} y={24} w={772} h={960} style={{ background: C.paper, borderRadius: 64, overflow: 'hidden' }}>
          <Box x={44} y={34} w={690} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span data-umd-text="phone-table" style={{ fontFamily: F.serif, fontWeight: 650, fontSize: 66 }}>Table 4</span>
            <span data-umd-text="phone-net" style={{ fontWeight: 620, fontSize: 54, color: broken > 0.5 ? '#a32b12' : C.leaf }}>{broken > 0.5 ? 'No internet' : 'Online'}</span>
          </Box>
          {[{ id: 'z', name: 'Mocha', n: 1 }, ...ITEMS].map((it, i) => {
            const t = it.id === 'z' ? 1 : p(`tap-${it.id}`);
            const sent = it.id === 'z' ? first >= 1 : p(`send-${it.id}`) >= 1;
            return t <= 0 ? null : (
              <Box key={it.id} x={30} y={140 + i * 85} w={712} h={76} style={{ background: C.cream, borderRadius: 22, transform: `scale(${lerp(0.9, 1, t)})`, opacity: Math.min(1, t * 2), display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 26px', boxSizing: 'border-box' }}>
                <span data-umd-text={`item-${it.id}`} style={{ fontSize: 54, fontWeight: 560 }}>{it.n}× {it.name}</span>
                <i style={{ width: 30, height: 30, borderRadius: 15, background: sent ? C.leaf : C.amber }} />
              </Box>
            );
          })}
        </Box>
      </Box>

      <PrintOut p={p('print')} sign={p('sign')} say={['The net can go.', 'Orders don’t.']} small={['New tabs and payments', 'wait for the net.']} />
    </Film>
  );
};
