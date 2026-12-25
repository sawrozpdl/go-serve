// Box probe: logs where every marked text sits on every frame, for tools/collect-boxes.mjs and the report.
// Mark text with data-umd-text="<id>" and put one <BoxProbe /> last in the composition. Render with --log=verbose.
// Frames inside <MotionBlur> are skipped: the same text is drawn many times there and nobody reads it at that speed.
import { useEffect } from 'react';
import { continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';

// Top and bottom of the letters themselves on a one-line element. A line box also holds empty space above and
// below, so tightly set headlines would look as if they overlap. Longer text keeps its full box.
const inkOf = (el: HTMLElement, r: DOMRect) => {
  const s = getComputedStyle(el);
  const size = parseFloat(s.fontSize);
  if (!el.textContent || el.offsetHeight > size * 1.7) return [r.top, r.bottom];
  const c = document.createElement('canvas').getContext('2d')!;
  c.font = `${s.fontWeight} ${size}px ${s.fontFamily}`;
  const m = c.measureText(el.textContent);
  const base = (el.offsetHeight - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent;
  const k = r.height / el.offsetHeight; // any scale on the way up
  return [r.top + (base - m.actualBoundingBoxAscent) * k, r.top + (base + m.actualBoundingBoxDescent) * k];
};

// Added for these films: a word under another sheet of paper, or off the frame, is not on screen. Looks at what
// is really painted above the word at three points; only something opaque counts as a cover.
const solid = (el: Element) => {
  const s = getComputedStyle(el);
  const rgba = s.backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
  return Number(s.opacity) > 0.9 && (s.backgroundImage !== 'none' || (rgba[3] ?? 1) > 0.9);
};
const hidden = (el: HTMLElement, left: number, right: number, top: number, bottom: number) =>
  [0.1, 0.5, 0.9].every((t) => {
    const stack = document.elementsFromPoint(left + (right - left) * t, (top + bottom) / 2);
    const at = stack.findIndex((n) => n === el || el.contains(n));
    return at < 0 || stack.slice(0, at).some((n) => !n.contains(el) && solid(n));
  });

export const BoxProbe = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  useEffect(() => {
    const handle = delayRender(`umd box probe frame ${frame}`);
    requestAnimationFrame(() => requestAnimationFrame(() => { // umd-allow: measurement probe, not animation
      const boxes = [...document.querySelectorAll<HTMLElement>('[data-umd-text]')].flatMap((el) => {
        if (el.closest('[data-umd-blur]')) return [];
        let o = 1;
        const r = el.getBoundingClientRect();
        let { left, right } = r;
        let [top, bottom] = inkOf(el, r);
        const full = bottom - top;
        for (let n: HTMLElement | null = el; n; n = n.parentElement) {
          const s = getComputedStyle(n);
          o *= Number(s.opacity);
          // text waiting behind its own mask is not on screen
          if (n !== el && n.dataset.umdMask !== undefined) { const m = n.getBoundingClientRect(); left = Math.max(left, m.left); top = Math.max(top, m.top); right = Math.min(right, m.right); bottom = Math.min(bottom, m.bottom); }
        }
        if (o < 0.05 || right - left < 1 || bottom - top < full * 0.95) return []; // still rising from behind its mask: nobody can read it yet
        if (hidden(el, left, right, top, bottom)) return [];
        return [{ id: el.dataset.umdText!, text: el.textContent ?? '', x: Math.round(left), y: Math.round(top), w: Math.round(right - left), h: Math.round(bottom - top) }];
      });
      console.log('UMD_BOXES ' + JSON.stringify({ frame, width, height, boxes }));
      continueRender(handle);
    }));
  }, [frame, width, height]);
  return null;
};
