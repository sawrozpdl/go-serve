import { AbsoluteFill } from 'remotion';
import { Box, C, F, Film, Hook, Line, Paper, PrintOut, Row, lerp, mix, useScore } from '../../src/kit';
import score from './score.json';

/* The red cloth notebook every shop has. It opens, its writing gives up, and
 * the same visits come out as one account. */
const RED = '#8f2318';
const BOOK = { x: 130, y: 610, w: 820, h: 890 };
const WRITING = [
  { t: 'रमेश — मोमो ६४०', y: 90, rot: -1.6, fate: 'keep' },
  { t: 'सीता — खाना ५८०', y: 215, rot: 0.8, fate: 'smudge' },
  { t: 'रमेश — थुक्पा ??', y: 340, rot: -0.6, fate: 'fade' },
  { t: 'को हो यो?', y: 480, rot: 2.4, fate: 'cross' },
  { t: 'रमेश — दियो ५००?', y: 615, rot: -2, fate: 'fade' },
];

export const Khata = () => {
  const { frame, p, since } = useScore(score);
  /* The cover is already lifting before it opens; the tea keeps spreading after it lands. */
  const open = Math.max(p('open'), mix(frame, [0, 74], [0, 0.07]));
  const spread = mix(since('spill'), [8, 100], [0, 0.3]);
  const lose = p('lose');
  const clean = p('clean');
  const paid = p('paid');
  return (
    <Film id="khata">
      <AbsoluteFill style={{ background: C.kraft }} />
      <Hook id="hook-1" y={226} size={150} p={p('hook-1')} out={p('hook-out')}>उधारो</Hook>
      <Hook id="hook-2" y={420} size={118} p={p('hook-2')} out={p('hook-out')} color={RED}>कपीमा हरायो?</Hook>
      <Line id="lost-1" y={250} size={100} p={p('lost')} out={p('lost-out')}>Who owes what,</Line>
      <Line id="lost-2" y={372} size={100} color={RED} p={p('lost', 5)} out={p('lost-out')}>in a wet notebook.</Line>

      {/* the notebook: page first, then the cover hinging off it */}
      <Box x={BOOK.x} y={BOOK.y + clean * 1500} w={BOOK.w} h={BOOK.h} style={{ perspective: 2200, transform: `rotate(${lerp(-2.5, 0, p('open')) + mix(frame, [104, 206], [0, 2.2]) + clean * 9}deg)` }}>
        <Box x={14} y={14} w={BOOK.w - 14} h={BOOK.h - 10} style={{ background: C.stone, borderRadius: 14, boxShadow: '0 40px 60px rgba(40,25,5,.35)' }} />
        <Box x={8} y={6} w={BOOK.w - 20} h={BOOK.h - 14} style={{ background: `repeating-linear-gradient(${C.paper} 0 62px, #b9cbd6 62px 65px)`, borderRadius: 10, overflow: 'hidden' }}>
          <Box x={96} y={0} w={4} h="100%" style={{ background: '#d98c80' }} />
          {/* tea, spilled */}
          <Box x={430} y={150} w={330} h={330} style={{ borderRadius: '48% 52% 50% 50%', border: '20px solid rgba(138,77,0,.28)', boxSizing: 'border-box', background: 'rgba(138,77,0,.10)', transform: `scale(${lerp(0.6, 1, p('spill')) + spread})`, opacity: p('spill') }} />
          {open > 0.35 && WRITING.map((r, i) => {
            const t = Math.min(1, Math.max(0, lose * 1.6 - i * 0.12));
            const gone = r.fate === 'fade' ? 1 - t * 0.72 : 1;
            return (
              <Box key={r.t} x={122} y={r.y} w={660} style={{ transform: `rotate(${r.rot}deg)`, transformOrigin: '0 50%', opacity: gone, filter: r.fate === 'smudge' ? `blur(${t * 7}px)` : undefined }}>
                <span data-umd-text={`hand-${i}`} style={{ fontFamily: F.hand, fontWeight: 700, fontSize: 70, color: '#22366b', whiteSpace: 'nowrap', lineHeight: 1.5 }}>{r.t}</span>
                {r.fate === 'cross' && <Box x={-10} y={50} w={330} h={8} style={{ background: '#22366b', transformOrigin: '0 0', transform: `rotate(-4deg) scaleX(${t})` }} />}
              </Box>
            );
          })}
        </Box>
        <Box w={BOOK.w} h={BOOK.h} style={{ transformOrigin: '0 50%', transform: `rotateY(${-open * 172}deg)`, transformStyle: 'preserve-3d' }}>
          <Box w={BOOK.w} h={BOOK.h} style={{ background: `repeating-linear-gradient(45deg, rgba(0,0,0,.09) 0 3px, transparent 3px 7px), ${RED}`, borderRadius: 14, backfaceVisibility: 'hidden' }}>
            <Box x={190} y={190} w={440} h={250} style={{ background: C.wall, borderRadius: 8, display: 'grid', placeItems: 'center' }}>
              <span data-umd-text="cover" style={{ fontFamily: F.hand, fontWeight: 700, fontSize: 104, color: '#22366b' }}>खाता</span>
            </Box>
            <Box x={0} y={0} w={34} h={BOOK.h} style={{ background: 'rgba(0,0,0,.25)', borderRadius: '14px 0 0 14px' }} />
          </Box>
        </Box>
      </Box>

      <Line id="clean-1" y={250} size={100} p={p('clean-say')}>Now it’s one account.</Line>
      <Line id="clean-2" y={385} size={66} font={F.sans} weight={520} p={p('clean-say', 6)}>{paid > 0.4 ? 'Paid some? It comes off.' : 'Every visit, with its bill.'}</Line>
      <Paper x={110} y={lerp(-1100, 600, clean)} w={860} h={870} seed={4}>
        <Box x={55} y={44} w={750}><span data-umd-text="name" style={{ fontFamily: F.serif, fontWeight: 700, fontSize: 104 }}>Ramesh</span></Box>
        <Box x={55} y={200} w={750} style={{ borderTop: `5px dashed ${C.stone}` }} />
        <Row id="visit-1" x={55} y={238} w={750} size={60} left="Mon · 2× Momo" right="640" p={p('visit-1')} />
        <Row id="visit-2" x={55} y={338} w={750} size={60} left="Thu · Veg Thukpa" right="280" p={p('visit-2')} />
        <Row id="payment" x={55} y={438} w={750} size={60} left="Fri · Paid cash" right="−500" p={paid} color={C.leaf} />
        <Box x={0} y={590} w={860} h={280} style={{ background: C.amber, transform: `translateY(${lerp(300, 0, p('visit-1'))}px)` }}>
          <Box x={55} y={26} w={400}><span data-umd-text="owes" style={{ fontWeight: 600, fontSize: 60 }}>Owes you</span></Box>
          <Box x={55} y={96} w={750}><span data-umd-text="hero:balance" style={{ fontFamily: F.serif, fontWeight: 700, fontSize: 128, lineHeight: 1.1 }}>Rs {Math.round((640 * p('visit-1') + 280 * p('visit-2') - 500 * mix(paid, [0.2, 1], [0, 1])) / 10) * 10}</span></Box>
        </Box>
      </Paper>

      <PrintOut p={p('print')} sign={p('sign')} say={['Trust them.', 'Write it down.']} small={['Made-up names, made-up', 'figures.']} />
    </Film>
  );
};
