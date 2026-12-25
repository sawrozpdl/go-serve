import { AbsoluteFill } from 'remotion';
import { Box, C, F, Film, Hook, Line, Paper, PrintOut, Row, Stamp, lerp, mix, rs, useScore } from '../../src/kit';
import score from './score.json';

/* One take, one ticket. It is the table, then the kitchen's ticket, then it
 * turns over and is the bill. The world moves; the ticket stays. */
const W = 840;
const H = 800;
const TILE = { x: 60, y: 920, w: 300, h: 270 };
const LINES = [
  { id: 'momo', name: 'Chicken Momo', n: 2, price: 320 },
  { id: 'rice', name: 'Cheese Fried Rice', n: 1, price: 300 },
];
const sub = LINES.reduce((n, l) => n + l.n * l.price, 0);
const service = sub * 0.1;
const vat = (sub + service) * 0.13;

export const Momo = () => {
  const { frame, p, since } = useScore(score);
  const open = p('open');
  const lift = p('lift');
  const turn = p('turn');
  const press = p('press');
  const clock = 38 + Math.floor(Math.max(0, since('lift')) / 3);
  const swing = lift >= 1 ? Math.sin(since('lift') / 7) * 3 * Math.exp(-(since('lift') - 24) / 26) : 0;
  const back = turn > 0.5;
  /* Nothing is ever quite still: the tile swells before the tap, the ticket gathers itself before it goes. */
  const eager = mix(frame, [0, 58], [0, 1]) * (1 - open);
  const gather = mix(frame, [100, 154], [0, 1]) * (1 - lift);
  const settle = mix(since('turn'), [28, 140], [0, 5]);
  const floorY = lift * 2300;
  const x = lerp(TILE.x, 120, open);
  const y = lerp(TILE.y, 640, open);
  const w = lerp(TILE.w, W, open);
  const h = lerp(TILE.h, H, open);
  const blur = Math.sin(Math.PI * mix(lift, [0.05, 0.95], [0, 1])) * 16;
  return (
    <Film id="momo">
      <AbsoluteFill style={{ background: C.amber }} />
      {/* the floor drops away and the kitchen comes down in its place */}
      <Box y={floorY} w={1080} h={1920} style={{ background: C.wall, filter: blur > 1 ? `blur(${blur / 3}px)` : undefined }}>
        {['T1', 'T2', 'T3', '', 'T5', 'T6'].map((t, i) =>
          t === '' ? null : (
            <Box key={t} x={60 + (i % 3) * 330} y={600 + Math.floor(i / 3) * 320} w={300} h={270} style={{ background: C.paper, borderRadius: 28, border: `4px solid ${C.kraft}`, boxSizing: 'border-box', opacity: 1 - open, transform: `scale(${1 - open * 0.12})` }}>
              <span data-umd-text={`floor-${t}`} style={{ position: 'absolute', left: 30, top: 20, fontFamily: F.serif, fontStyle: 'italic', fontWeight: 600, fontSize: 82, color: C.mute }}>{t}</span>
            </Box>
          ),
        )}
      </Box>
      <Box y={-2300 + floorY + turn * 2300} w={1080} h={2300} style={{ background: C.night, filter: blur > 1 ? `blur(${blur / 3}px)` : undefined }}>
        <Box x={0} y={606} w={1080} h={26} style={{ background: C.stone }} />
      </Box>

      <Hook id="hook-table" y={226} size={150} p={p('hook-table')} out={p('hook-out')}>टेबल ४ मा</Hook>
      <Hook id="hook-momo" y={405} size={150} p={p('hook-momo')} out={p('hook-out')} color={C.brown}>मोमो।</Hook>
      <Line id="say-tap" y={330} size={116} p={p('say-tap')} out={p('tap-out')}>Tap it in.</Line>
      <Line id="say-cook" y={250} size={104} color={C.paper} p={p('say-cook')} out={p('cook-out')}>The kitchen has it.</Line>
      <Line id="say-cook-2" y={390} size={72} font={F.sans} weight={520} color={C.kraft} p={p('say-cook', 6)} out={p('cook-out')}>No walking. No shouting.</Line>
      <Line id="say-bill" y={250} size={104} p={p('say-bill')}>It’s already the bill.</Line>
      <Line id="say-bill-2" y={390} size={72} font={F.sans} weight={520} p={p('say-bill', 6)}>Service and VAT, done.</Line>

      <Box x={x} y={y - Math.sin(Math.PI * lift) * 60 + gather * 26} w={w} h={h} style={{ perspective: 1900 }}>
        <Box w="100%" h="100%" style={{ transformOrigin: turn > 0 ? '50% 50%' : '50% 0', transform: `rotate(${swing}deg) rotateY(${turn * 180 + settle}deg) scale(${1 + 0.07 * eager - 0.05 * Math.sin(Math.PI * press) - 0.1 * Math.sin(Math.PI * turn)})` }}>
          <Paper w={w} h={h} bottom={open > 0.3} bg={open < 1 ? `color-mix(in srgb, ${C.amber} ${(1 - open) * 100}%, ${C.paper})` : C.paper} lift={1 + lift * 0.4} style={{ transform: back ? 'scaleX(-1)' : undefined }} inner={{ borderRadius: lerp(28, 0, open) }}>
            {!back && (
              <>
                <Box x={lerp(30, 55, open)} y={lerp(20, 44, open)} w={720}><span data-umd-text="hero:ticket" style={{ fontFamily: F.serif, fontStyle: 'italic', fontWeight: 650, fontSize: lerp(82, 104, open), whiteSpace: 'nowrap' }}>{open > 0.6 ? 'Table 4' : 'T4'}</span></Box>
                {lift > 0.6 && <Box x={560} y={70} w={230} style={{ textAlign: 'right' }}><span data-umd-text="clock" style={{ fontFamily: F.mono, fontWeight: 650, fontSize: 66 }}>{Math.floor(clock / 60)}:{String(clock % 60).padStart(2, '0')}</span></Box>}
                {open > 0.9 && <Box x={55} y={205} w={730} style={{ borderTop: `5px dashed ${C.stone}` }} />}
                {LINES.map((l, i) => <Row key={l.id} id={`line-${l.id}`} x={55} y={250 + i * 120} w={730} size={66} left={`${l.n}× ${l.name}`} p={p(`add-${l.id}`)} bold />)}
              </>
            )}
            {back && (
              <>
                {LINES.map((l, i) => <Row key={l.id} id={`bill-${l.id}`} x={50} y={52 + i * 84} w={740} size={56} left={`${l.n}× ${l.name}`} right={String(l.n * l.price)} />)}
                <Row id="service" x={50} y={252} w={740} size={56} left="Service 10%" right={service.toFixed(2)} p={p('add-tax')} />
                <Row id="vat" x={50} y={336} w={740} size={56} left="VAT 13%" right={vat.toFixed(2)} p={p('add-tax', 7)} />
                <Box x={50} y={446} w={740} style={{ borderTop: `5px dashed ${C.stone}` }} />
                <Row id="total" x={50} y={480} w={740} size={76} left="Total" right={rs(sub + service + vat, true)} p={p('total')} bold />
              </>
            )}
          </Paper>
        </Box>
        {turn <= 0 && <Stamp id="ready" x={270} y={540} p={p('ready')} color={C.leaf} size={120}>Ready</Stamp>}
        <Stamp id="paid" x={290} y={610} p={p('paid')} color={C.leaf} size={112}>Paid</Stamp>
      </Box>

      <PrintOut p={p('print')} sign={p('sign')} say={['One order.', 'Written once.']} small={['Made-up cafe, made-up', 'figures.']} />
    </Film>
  );
};
