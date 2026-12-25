import { AbsoluteFill } from 'remotion';
import { Box, C, F, Film, Hook, Line, Paper, PrintOut, Row, Stamp, lerp, mix, rs, useScore } from '../../src/kit';
import score from './score.json';

/* One strip of paper is the whole day's sales, and its height is the money:
 * every piece that tears off is cut to scale. */
const DAY = 24860;
const COSTS = [
  { id: 'food', label: 'Ingredients', amount: 9120 },
  { id: 'rent', label: 'Rent and pay', amount: 9400 },
  { id: 'rest', label: 'Gas and power', amount: 2500 },
];
const KEPT = DAY - COSTS.reduce((n, c) => n + c.amount, 0);
const STRIP = { x: 120, y: 640, w: 840, h: 860 };
const tall = (amount: number) => (amount / DAY) * STRIP.h;

export const Kept = () => {
  const { p, since } = useScore(score);
  const gone = COSTS.map((c) => p(`tear-${c.id}`));
  const left = DAY - COSTS.reduce((n, c, i) => n + c.amount * mix(gone[i], [0, 0.45], [0, 1]), 0);
  const grow = p('grow');
  const stub = tall(KEPT);
  let y = STRIP.y + stub;
  const pieces = COSTS.map((c, i) => {
    const piece = { ...c, y, h: tall(c.amount), t: gone[i] };
    y += piece.h;
    return piece;
  });
  return (
    <Film id="kept">
      <AbsoluteFill style={{ background: C.amber }} />
      <Hook id="hook-sold" y={226} size={150} p={p('hook-sold')} out={p('hook-out')}>कति बेच्यौ?</Hook>
      <Hook id="hook-kept" y={420} size={150} p={p('hook-kept')} out={p('hook-out')} color={C.brown}>कति बच्यो?</Hook>
      <Line id="day-label" y={232} size={70} font={F.sans} weight={560} p={p('day-label')} out={p('day-out')}>A sample day at a cafe</Line>
      <Line id="day-total" y={330} size={190} font={F.serif} weight={700} p={p('day-total')} out={p('day-out')}>{rs(Math.round(left / 10) * 10)}</Line>

      {/* What is torn off falls towards the viewer, last piece first. */}
      {pieces.map((c, i) => {
        const t = c.t;
        if (t >= 1) return null;
        const side = i % 2 ? 1 : -1;
        const from = p('strip');
        return (
          <Box key={c.id} x={STRIP.x} y={c.y + (1 - from) * 1340} w={STRIP.w} h={c.h}
            style={{ perspective: 1500, transform: `translate(${side * t * 260}px, ${t * t * 1500}px) rotate(${side * t * 24}deg)`, filter: t > 0.35 ? `blur(${mix(t, [0.35, 1], [0, 9])}px)` : undefined }}>
            <Paper w={STRIP.w} h={c.h} top={t > 0} bottom={i === COSTS.length - 1 || gone[i + 1] > 0} seed={i + 2} lift={t > 0 ? 1 : 0.25} style={{ transformOrigin: side > 0 ? '0 0' : '100% 0', transform: `rotateX(${-t * 50}deg) scale(${1 + t * 0.25})` }}>
              {t <= 0 && <Box w="100%" style={{ borderTop: `4px dashed ${C.stone}` }} />}
              <Row id={`cost-${c.id}`} y={c.h / 2 - (c.h < 100 ? 45 : 42)} size={c.h < 100 ? 54 : 60} w={STRIP.w - 110} x={55} left={c.label} right={rs(c.amount).replace('Rs ', '−')} p={p('labels', i * 5)} />
            </Paper>
          </Box>
        );
      })}

      {/* What is left grows until it is the page the rest is written on. */}
      <Paper
        x={lerp(STRIP.x, -40, grow)} y={lerp(STRIP.y + (1 - p('strip')) * 1340, -40, grow)} w={lerp(STRIP.w, 1160, grow)} h={lerp(stub, 2000, grow)} bottom={gone[0] > 0} seed={9} lift={gone[0] > 0 ? 1 - grow * 0.6 : 0.25}
      >
        {grow < 0.05 && <Row id="kept-row" y={stub / 2 - 46} size={64} x={55} w={STRIP.w - 110} bold left="Left for you" right={since('tear-food') > 26 ? rs(KEPT) : '?'} p={p('labels', 15)} color={C.brown} />}
      </Paper>
      <Line id="kept-say" y={300} size={92} p={p('kept-say')} out={p('kept-out')}>You kept</Line>
      <Line id="kept-sum" y={410} size={210} weight={700} color={C.brown} p={p('kept-sum')} out={p('kept-out')}>{rs(KEPT)}</Line>
      <Line id="kept-per" y={690} size={66} font={F.sans} weight={520} p={p('kept-per')} out={p('kept-out')}>Rs 15 out of every Rs 100.</Line>

      <Line id="night-1" y={240} size={88} p={p('night')}>GoServe checks at</Line>
      <Line id="night-2" y={350} size={88} p={p('night', 4)}>night for what eats it.</Line>
      <Box x={120} y={lerp(1980, 640, p('finding'))} w={840} h={620} style={{ transform: `rotate(${lerp(5, -1.6, p('finding'))}deg)` }}>
        <Paper w={840} h={620} seed={12} bg={C.wall}>
          <Line id="finding-name" x={55} y={50} w={740} size={84} p={p('finding')}>Walnut Brownie</Line>
          <Row id="finding-cost" y={205} x={55} w={730} size={62} left="Costs you" right="Rs 228" />
          <Row id="finding-sell" y={305} x={55} w={730} size={62} left="Sells for" right="Rs 210" />
        </Paper>
        <Stamp id="loses" x={150} y={428} p={p('stamp')} color="#a32b12" size={92} rot={-6}>−Rs 18 each</Stamp>
      </Box>

      <PrintOut p={p('print')} sign={p('sign')} say={['Know what', 'you kept.']} small={['Made-up cafe, made-up', 'figures.']} />
    </Film>
  );
};
