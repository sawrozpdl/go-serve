import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AbsoluteFill,
  Audio,
  Easing,
  Img,
  continueRender,
  delayRender,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
} from 'remotion';
import '@fontsource/martel/devanagari-900.css';
import '@fontsource/kalam/devanagari-700.css';
import '@fontsource/kalam/latin-700.css';
import '@fontsource-variable/fraunces/index.css';
import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import { BoxProbe } from './BoxProbe';

/* Light-theme values from packages/design-tokens/src/tokens.css. */
export const C = {
  paper: '#fdfaf3',
  cream: '#f6f1e6',
  wall: '#ede7d7',
  kraft: '#cdc4ad',
  stone: '#b3a98e',
  mute: '#4a4232',
  ink: '#080704',
  night: '#100d14',
  amber: '#ffa319',
  brown: '#8a4d00',
  leaf: '#3f6310',
  lime: '#a3f02c',
};
export const F = {
  nepali: "'Martel'",
  hand: "'Kalam'",
  serif: "'Fraunces Variable'",
  sans: "'Inter Variable'",
  mono: "'JetBrains Mono Variable'",
};

/** Every move in a film comes from its score.json, so the score can't drift from the picture. */
export type Move = {
  id: string;
  scene: string;
  role: string;
  token: string;
  startFrame: number;
  frames: number;
  sound?: { kind: string; db?: number; weight?: number; length?: number; pan?: number; at?: number };
};
const FPS = 30;
const curves: Record<string, (t: number) => number> = {
  out: Easing.bezier(0.23, 1, 0.32, 1),
  inout: Easing.bezier(0.77, 0, 0.175, 1),
  drive: Easing.bezier(0.6, 0, 0.3, 1),
  fall: Easing.bezier(0.5, 0, 0.85, 0.55),
  /* A thermal printer: a line, a tiny stop, a line. */
  feed: (t) => {
    const n = 7;
    const i = Math.min(n - 1, Math.floor(t * n));
    return (i + Easing.bezier(0.3, 0, 0.3, 1)(Math.min(1, (t * n - i) / 0.72))) / n;
  },
};
export const useScore = (score: { elements: Move[] }) => {
  const frame = useCurrentFrame();
  const get = (id: string) => {
    const m = score.elements.find((e) => e.id === id);
    if (!m) throw new Error(`"${id}" is not in the score`);
    return m;
  };
  const p = (id: string, shift = 0) => {
    const m = get(id);
    const f = frame - m.startFrame - shift;
    if (m.token === 'snap') return f <= 0 ? 0 : spring({ frame: f, fps: FPS, config: { damping: 20, stiffness: 200 } });
    return curves[m.token](Math.min(1, Math.max(0, f / m.frames)));
  };
  return { frame, p, since: (id: string) => frame - get(id).startFrame, on: (id: string) => frame >= get(id).startFrame };
};
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const mix = (t: number, from: number[], to: number[]) => interpolate(t, from, to, { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
export const rs = (n: number, paisa = false) =>
  `Rs ${n.toLocaleString('en-IN', { minimumFractionDigits: paisa ? 2 : 0, maximumFractionDigits: paisa ? 2 : 0 })}`;

const FACES = [
  `900 100px ${F.nepali}`,
  `700 100px ${F.hand}`,
  `600 100px ${F.serif}`,
  `600 100px ${F.sans}`,
  `600 100px ${F.mono}`,
];
/** One film: waits for its real fonts, carries its sound, and measures its text. */
export const Film = ({ id, children }: { id: string; children: ReactNode }) => {
  const [handle] = useState(() => delayRender('fonts'));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    Promise.all(FACES.map((f) => document.fonts.load(f, f.includes('Martel') || f.includes('Kalam') ? 'कति' : 'Rs'))).then((r) => {
      const missing = FACES.filter((_, i) => r[i].length === 0);
      if (missing.length) throw new Error(`fonts did not load: ${missing.join(', ')}`);
      setReady(true);
      continueRender(handle);
    });
  }, [handle]);
  return (
    <AbsoluteFill style={{ background: C.cream, fontFamily: F.sans, color: C.ink, fontVariantNumeric: 'tabular-nums' }}>
      {ready && children}
      <Audio src={staticFile(`sfx/${id}.m4a`)} />
      {ready && <ClipCheck />}
      {ready && <BoxProbe />}
    </AbsoluteFill>
  );
};

export const Box = ({ x = 0, y = 0, w, h, style, children }: { x?: number; y?: number; w?: number | string; h?: number | string; style?: CSSProperties; children?: ReactNode }) => (
  <div style={{ position: 'absolute', left: x, top: y, width: w, height: h, ...style }}>{children}</div>
);

/** The largest size, up to the one asked for, at which the words fit the width. */
const fit = (text: string, font: string, weight: number, size: number, w: number, track: number) => {
  const c = document.createElement('canvas').getContext('2d')!;
  c.font = `${weight} ${size}px ${font}`;
  const wide = c.measureText(text).width + text.length * size * track;
  return Math.floor(size * Math.min(1, (w - 6) / wide));
};

/** Reports any text its own box cuts off; scripts/render.mjs fails the render on it. */
const ClipCheck = () => {
  const frame = useCurrentFrame();
  useEffect(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-umd-text]')) {
      const box = el.parentElement!;
      if (box.scrollWidth > box.clientWidth + 3) console.log(`CLIPPED ${el.dataset.umdText} at frame ${frame}`);
    }
  }, [frame]);
  return null;
};

/** A line of type that rises from behind its own baseline, and leaves the same way. */
export const Line = ({ id, y, size: ask, p, out = 0, font = F.serif, weight = 600, color = C.ink, x = 100, w = 880, align = 'left', lh = 1.25, children }: {
  id: string; y: number; size: number; p: number; out?: number; font?: string; weight?: number; color?: string; x?: number; w?: number; align?: 'left' | 'center' | 'right'; lh?: number; children: string;
}) => {
  if (p <= 0 || out >= 1) return null;
  const track = font === F.serif ? -0.02 : 0;
  const size = fit(children, font, weight, ask, w, track);
  return (
    <div data-umd-mask="" style={{ position: 'absolute', left: x, top: y, width: w, height: size * lh, overflow: 'hidden', textAlign: align }}>
      <span
        data-umd-text={id}
        style={{
          display: 'inline-block', whiteSpace: 'nowrap', fontFamily: font, fontWeight: weight, fontSize: size, lineHeight: lh, color,
          letterSpacing: `${track}em`,
          transform: `translateY(${lerp(105, 0, p) - out * 105}%)`,
        }}
      >
        {children}
      </span>
    </div>
  );
};
/** The Nepali hook. Tall line box: matras and rakars need the room. */
export const Hook = (props: Omit<Parameters<typeof Line>[0], 'font' | 'weight'>) => <Line lh={1.62} {...props} font={F.nepali} weight={900} />;

/* A torn edge: the same teeth every time for the same seed. */
const teeth = (n: number, seed: number) =>
  Array.from({ length: n + 1 }, (_, i) => ({ x: (i / n) * 100, d: 6 + 9 * Math.abs(Math.sin(i * 12.9898 + seed * 78.233)) }));
export const torn = (top: boolean, bottom: boolean, seed = 1) => {
  const a = teeth(34, seed).map((t) => `${t.x}% ${top ? t.d : 0}px`);
  const b = teeth(34, seed + 3).reverse().map((t) => `${t.x}% calc(100% - ${bottom ? t.d : 0}px)`);
  return `polygon(${[...a, ...b].join(',')})`;
};
/** A piece of paper. The shadow sits on a wrapper, because a clipped sheet can't cast its own. */
export const Paper = ({ x = 0, y = 0, w, h, top = false, bottom = true, seed = 1, bg = C.paper, lift = 1, style, inner, children }: {
  x?: number; y?: number; w: number; h: number; top?: boolean; bottom?: boolean; seed?: number; bg?: string; lift?: number; style?: CSSProperties; inner?: CSSProperties; children?: ReactNode;
}) => (
  <div style={{ position: 'absolute', left: x, top: y, width: w, height: h, filter: `drop-shadow(0 ${3 * lift}px ${3 * lift}px rgba(40,25,5,.22)) drop-shadow(0 ${22 * lift}px ${26 * lift}px rgba(40,25,5,.2))`, ...style }}>
    <div style={{ position: 'absolute', inset: 0, background: bg, clipPath: torn(top, bottom, seed), ...inner }}>{children}</div>
  </div>
);

/** Real paper bends: the sheet is cut into thin slices, each turned a little more than the last. */
export const Curl = ({ x, y, w, h, bend, slices = 44, children }: { x: number; y: number; w: number; h: number; bend: (t: number) => number; slices?: number; children: ReactNode }) => {
  const sh = h / slices;
  let sy = 0;
  let sz = 0;
  const flat = Array.from({ length: slices }, (_, i) => bend((i + 0.5) / slices)).findIndex((d) => d !== 0);
  const parts = Array.from({ length: slices }, (_, i) => {
    const deg = bend((i + 0.5) / slices);
    const a = (deg * Math.PI) / 180;
    const at = { y: sy, z: sz, deg };
    sy += sh * Math.cos(a);
    sz += sh * Math.sin(a);
    return at;
  });
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: w, height: h, transformStyle: 'preserve-3d' }}>
      {/* The part that lies flat is drawn once, whole, so it has no seams. */}
      {parts.map((s, i) => i > 0 && i < flat ? null : (
        <div
          key={i}
          data-umd-mask=""
          style={{
            position: 'absolute', left: 0, top: 0, width: w, height: (i === 0 && flat > 0 ? flat * sh : sh) + 1.5, overflow: 'hidden', transformOrigin: '0 0', background: C.paper,
            transform: `translate3d(0,${s.y}px,${s.z}px) rotateX(${s.deg}deg)`,
          }}
        >
          <div style={{ position: 'absolute', left: 0, top: -i * sh, width: w, height: h }}>{children}</div>
          <div style={{ position: 'absolute', left: 0, top: 0, width: w, height: sh + (i < slices - 1 ? 0 : 1.5), background: s.deg > 0 ? '#5a3a10' : '#fff', opacity: Math.min(0.5, Math.abs(s.deg) / 110) }} />
        </div>
      ))}
    </div>
  );
};

/** One printed row: what, dots, how much. */
export const Row = ({ id, y, left, right, size = 56, x = 50, w, p = 1, bold, color = C.ink, font = F.sans }: {
  id: string; y: number; left: ReactNode; right?: ReactNode; size?: number; x?: number; w: number; p?: number; bold?: boolean; color?: string; font?: string;
}) =>
  p <= 0 ? null : (
    <div data-umd-mask="" style={{ position: 'absolute', left: x, top: y, width: w, height: size * 1.35, display: 'flex', alignItems: 'baseline', gap: 14, overflow: 'hidden', clipPath: `inset(0 ${100 - p * 100}% 0 0)`, fontSize: size, lineHeight: 1.35, fontWeight: bold ? 750 : 520, color, fontFamily: font, whiteSpace: 'nowrap' }}>
      <span data-umd-text={`${id}-what`} style={{ flexShrink: 0 }}>{left}</span>
      {right !== undefined && <span style={{ flex: 1, borderBottom: `4px dotted ${C.stone}`, transform: 'translateY(-8px)' }} />}
      {right !== undefined && <span data-umd-text={`${id}-amount`} style={{ fontFamily: F.mono, fontWeight: bold ? 750 : 560, letterSpacing: '-0.05em', wordSpacing: '-0.25em', flexShrink: 0 }}>{right}</span>}
    </div>
  );

/** A rubber stamp: lands heavy, squashes a hair, stays crooked. */
export const Stamp = ({ id, x, y, p, color = C.leaf, size = 110, rot = -9, children }: { id: string; x: number; y: number; p: number; color?: string; size?: number; rot?: number; children: ReactNode }) =>
  p <= 0 ? null : (
    <div style={{ position: 'absolute', left: x, top: y, transform: `rotate(${rot}deg) scale(${lerp(2.1, 1, p)})`, opacity: Math.min(1, p * 2.5), border: `9px solid ${color}`, borderRadius: 16, padding: '0 34px', color, fontFamily: F.serif, fontWeight: 750, fontSize: size, lineHeight: 1.3, whiteSpace: 'nowrap', background: 'rgba(253,250,243,.72)' }}>
      <span data-umd-text={`hero:${id}`}>{children}</span>
    </div>
  );

/** The ending every film shares: the receipt prints down over the picture and signs itself. */
export const PrintOut = ({ p, sign, say, small }: { p: number; sign: number; say: [string, string?]; small: string[] }) => {
  if (p <= 0) return null;
  const H = 1920 + 60;
  return (
    <Paper x={0} y={lerp(-H, 0, p)} w={1080} h={H} lift={1.4} seed={5}>
      <Line id="end-1" y={520} size={112} p={sign}>{say[0]}</Line>
      {say[1] && <Line id="end-2" y={655} size={112} p={sign} color={C.brown}>{say[1]}</Line>}
      <Box x={100} y={880} w={860} style={{ borderTop: `5px dashed ${C.stone}`, transformOrigin: '0 0', transform: `scaleX(${sign})` }} />
      <Box x={92} y={930} w={860} style={{ display: 'flex', alignItems: 'center', gap: 22, clipPath: `inset(-20% ${100 - sign * 100}% -20% 0)` }}>
        <Img src={staticFile('brand/cup.svg')} style={{ width: 150, height: 150 }} />
        <span data-umd-text="hero:goserve" style={{ fontFamily: F.serif, fontWeight: 700, fontSize: 118, letterSpacing: '-0.02em' }}>GoServe</span>
      </Box>
      <Line id="end-offer" y={1125} size={66} font={F.sans} weight={560} p={sign}>Free for 30 days. Link in bio.</Line>
      {small.map((s, i) => <Line key={s} id={`end-small-${i}`} y={1290 + i * 80} size={60} font={F.sans} weight={460} color={C.mute} p={sign}>{s}</Line>)}
    </Paper>
  );
};
