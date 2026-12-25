import { AbsoluteFill } from 'remotion';
import { Box, C, Curl, F, Film, Hook, Line, Paper, PrintOut, Row, Stamp, lerp, mix, rs, useScore } from '../../src/kit';
import score from './score.json';

/* Everything a guest takes slides under their door. When the door opens there
 * is one bill. Tea: 2 × 70, plus 10% service and 13% VAT. */
const SLIPS = [
  { id: 'tea', what: '2× Milk Tea', amount: 174.02 },
  { id: 'dinner', what: 'Dinner', amount: 746 },
  { id: 'nights', what: '2 nights', amount: 5469.2 },
];
const TOTAL = SLIPS.reduce((n, s) => n + s.amount, 0);
const DOOR = { x: 250, y: 616, w: 580, h: 814 };
const WOOD = '#6d3d08';

export const Room = () => {
  const { p, since } = useScore(score);
  const open = p('open');
  const unroll = p('unroll');
  const glow = SLIPS.reduce((n, s) => Math.max(n, Math.sin(Math.PI * p(`under-${s.id}`))), 0);
  const kept = SLIPS.reduce((n, s) => n + s.amount * (p(`under-${s.id}`) >= 1 ? 1 : 0), 0);
  const knock = Math.exp(-Math.max(0, since('open')) / 5) * (since('open') >= 0 ? 1 : 0);
  return (
    <Film id="room">
      <AbsoluteFill style={{ background: C.wall }} />
      <Box x={0} y={DOOR.y + DOOR.h} w={1080} h={600} style={{ background: C.kraft }} />
      <Hook id="hook-1" y={224} size={135} p={p('hook-1')} out={p('hook-out')}>कोठा १०१ मा</Hook>
      <Hook id="hook-2" y={398} size={135} p={p('hook-2')} out={p('hook-out')} color={C.brown}>चिया।</Hook>
      <Line id="send-1" y={245} size={104} p={p('send-say')} out={p('send-out')}>Order to the room.</Line>
      <Line id="send-2" y={385} size={66} font={F.sans} weight={520} p={p('send-say', 6)} out={p('send-out')}>{kept > 0 ? `On the bill: ${rs(kept, true)}` : 'It goes on the guest’s bill.'}</Line>

      {/* doorway, then the door */}
      <Box x={DOOR.x - 34} y={DOOR.y - 34} w={DOOR.w + 68} h={DOOR.h + 34} style={{ background: C.stone }} />
      <Box x={DOOR.x} y={DOOR.y} w={DOOR.w} h={DOOR.h} style={{ background: `linear-gradient(${C.amber}, #ffc25a)` }} />
      <Box x={DOOR.x} y={DOOR.y} w={DOOR.w} h={DOOR.h} style={{ perspective: 1700, perspectiveOrigin: '50% 40%' }}>
        <Box w={DOOR.w} h={DOOR.h - 12} style={{ transformOrigin: '0 50%', transform: `rotateY(${-open * 104 - knock * 2}deg)`, background: `linear-gradient(90deg, ${WOOD}, ${C.brown} 40%, ${WOOD})`, boxShadow: 'inset 0 0 0 10px rgba(0,0,0,.14)' }}>
          {[290, 570].map((y) => <Box key={y} x={76} y={y} w={DOOR.w - 152} h={216} style={{ boxShadow: 'inset 0 0 0 8px rgba(0,0,0,.18), inset 0 12px 18px rgba(0,0,0,.22)' }} />)}
          <Box x={170} y={66} w={240} h={150} style={{ background: C.amber, borderRadius: 14, display: 'grid', placeItems: 'center', boxShadow: '0 6px 12px rgba(0,0,0,.35)' }}>
            {open < 0.05 && <span data-umd-text="hero:101" style={{ fontFamily: F.serif, fontWeight: 750, fontSize: 112, lineHeight: 1 }}>101</span>}
          </Box>
          <Box x={DOOR.w - 72} y={440} w={42} h={42} style={{ background: C.amber, borderRadius: 21, boxShadow: '0 8px 10px rgba(0,0,0,.4)' }} />
        </Box>
      </Box>
      {/* light under the door when something passes */}
      <Box x={DOOR.x} y={DOOR.y + DOOR.h - 12} w={DOOR.w} h={12} style={{ background: open > 0 ? 'transparent' : glow > 0 ? C.amber : C.ink }} />

      {/* a slip stands up to be read, then lies down and goes under */}
      <div style={{ position: 'absolute', left: 0, top: 0, width: 1080, height: 1920 }}>
        {SLIPS.map((s, i) => {
          const show = p(`slip-${s.id}`);
          const under = p(`under-${s.id}`);
          if (show <= 0 || under >= 1) return null;
          const lie = mix(under, [0, 0.55], [0, 1]);
          const slide = mix(under, [0.4, 1], [0, 1]);
          return (
            <div key={s.id} style={{ position: 'absolute', left: 0, top: under > 0.4 ? DOOR.y + DOOR.h : 0, width: 1080, height: 1920, overflow: 'hidden' }}>
              <Box x={170} y={lerp(1960, 1140, show) + lie * 170 - slide * 330 - (under > 0.4 ? DOOR.y + DOOR.h : 0)} w={740} h={300} style={{ perspective: 1100 }}>
                <Paper w={740} h={300} seed={i + 6} style={{ transformOrigin: '50% 100%', transform: `rotateX(${lie * 74}deg) rotate(${(i - 1) * 2 * (1 - lie)}deg) scale(${lerp(1, 0.78, slide)})` }}>
                  <Box x={48} y={34} w={640}><span data-umd-text={`slip-${s.id}`} style={{ fontFamily: F.serif, fontWeight: 680, fontSize: 90, lineHeight: 1.2 }}>{s.what}</span></Box>
                  <Box x={48} y={160} w={640} style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span data-umd-text={`slip-${s.id}-room`} style={{ fontSize: 58, fontWeight: 540, color: C.mute, whiteSpace: 'nowrap' }}>Room 101</span>
                    <span data-umd-text={`slip-${s.id}-rs`} style={{ fontSize: 56, fontWeight: 650, fontFamily: F.mono, letterSpacing: '-0.05em', wordSpacing: '-0.25em', whiteSpace: 'nowrap' }}>{rs(s.amount, true)}</span>
                  </Box>
                </Paper>
              </Box>
            </div>
          );
        })}
      </div>

      <Line id="bill-1" y={245} size={104} p={p('bill-say')}>Checkout?</Line>
      <Line id="bill-2" y={375} size={104} color={C.brown} p={p('bill-say', 6)}>One bill.</Line>
      {/* the bill comes out of the doorway and rolls down towards you */}
      {unroll > 0 && (
        <Box w={1080} h={1920} style={{ perspective: 1500, perspectiveOrigin: '50% 45%' }}>
          <Box w={1080} h={1920} style={{ transformStyle: 'preserve-3d', transform: `translateZ(${lerp(-900, 0, unroll)}px)` }}>
            <Curl x={130} y={lerp(760, 570, unroll)} w={820} h={870} slices={30} bend={(t) => lerp(-150, 0, mix(unroll, [t * 0.6, t * 0.6 + 0.4], [0, 1])) + mix(t, [0.8, 1], [0, 26]) * unroll}>
              <Box x={55} y={50} w={710}><span data-umd-text="bill-name" style={{ fontFamily: F.serif, fontWeight: 700, fontSize: 84, whiteSpace: 'nowrap' }}>Asha, Room 101</span></Box>
              <Box x={55} y={190} w={710} style={{ borderTop: `5px dashed ${C.stone}` }} />
              {[SLIPS[2], SLIPS[1], SLIPS[0]].map((s, i) => <Row key={s.id} id={`bill-${s.id}`} x={55} y={228 + i * 100} w={710} size={60} left={s.what} right={s.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} />)}
              <Box x={55} y={548} w={710} style={{ borderTop: `5px dashed ${C.stone}` }} />
              <Row id="bill-total" x={55} y={580} w={710} size={74} bold left="Total" right={rs(TOTAL, true)} />
            </Curl>
          </Box>
        </Box>
      )}

      <Stamp id="paid" x={470} y={1292} p={p('paid')} color={C.leaf} size={100}>Paid</Stamp>

      <PrintOut p={p('print')} sign={p('sign')} say={['Rooms upstairs.', 'One bill.']} small={['For small lodges with a', 'kitchen. Made-up figures.']} />
    </Film>
  );
};
