/* The demo plays itself until someone touches it.
 *
 * A story is a list of real clicks on real buttons: the ghost cursor glides to
 * an element marked data-d="..." and presses it, so what plays is exactly what a
 * visitor would get. The first trusted tap, key press or focus inside the demo
 * ends it for good (until they ask to watch again), and that tap still counts. */

import { useEffect, useRef, useState, type RefObject } from 'react';

export type Step = { on: string; say: string; wait?: number };

/* Longer than it takes to read the caption is wasted; shorter and the screens
 * are a blur. */
const READ = 1500;
const GLIDE = 650;

export const STORY: Step[] = [
  { on: 'open-t4', say: 'Two guests sit down at table 4.', wait: 1800 },
  { on: 'item-momo', say: 'Momo for both of them…', wait: 900 },
  { on: 'item-momo', say: 'Momo for both of them…', wait: 250 },
  { on: 'internet', say: 'Then the internet goes.', wait: 900 },
  { on: 'item-fried-rice', say: 'The order keeps going.', wait: 1000 },
  { on: 'send', say: 'It waits safely on the phone.', wait: 1000 },
  { on: 'internet', say: 'The internet comes back.', wait: 1900 },
  { on: 'nav-kitchen', say: 'The kitchen gets it, once.', wait: 1500 },
  { on: 'ready-142', say: 'Food’s up.', wait: 1900 },
  { on: 'nav-floor', say: 'Back on the floor…', wait: 1100 },
  { on: 'open-t4', say: 'Table 4 wants the bill.', wait: 900 },
  { on: 'settle', say: 'Service and VAT are already worked out.', wait: 1100 },
  { on: 'pay-online', say: 'Paid.', wait: 2000 },
  { on: 'nav-morning', say: 'And the next morning, what you kept.', wait: 2200 },
  { on: 'finding-brownie', say: 'With the rows behind every number.', wait: 2400 },
];
const END = 5200;

export function useStory(root: RefObject<HTMLElement>, reset: () => void) {
  /* Off on the server and on first paint, so nothing moves before we know
   * whether this visitor asked for reduced motion. */
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number; press: boolean } | null>(null);
  const resetRef = useRef(reset);
  resetRef.current = reset;

  useEffect(() => {
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);
    const el = root.current;
    if (!el) return;
    let onScreen = false;
    const update = () => setVisible(onScreen && !document.hidden);
    const io = new IntersectionObserver(
      ([e]) => {
        onScreen = e.isIntersecting;
        update();
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    document.addEventListener('visibilitychange', update);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, [root]);

  useEffect(() => {
    if (!playing || !visible) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
    if (step >= STORY.length) {
      later(END, () => {
        resetRef.current();
        setCursor(null);
        setStep(0);
      });
    } else {
      const { on, wait = READ } = STORY[step];
      later(wait, () => {
        const stage = root.current;
        const target = stage?.querySelector<HTMLElement>(`[data-d="${on}"]`);
        if (!stage || !target) {
          setPlaying(false);
          setCursor(null);
          return;
        }
        /* Scroll inside the demo only; never move the visitor's page. */
        const pane = target.closest<HTMLElement>('[data-scroll]');
        if (pane) {
          const over = target.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 12;
          const under = target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
          if (over > 0) pane.scrollTop += over;
          else if (under < 0) pane.scrollTop += under;
        }
        const s = stage.getBoundingClientRect();
        const t = target.getBoundingClientRect();
        const at = { x: t.left - s.left + t.width * 0.55, y: t.top - s.top + t.height * 0.6 };
        setCursor({ ...at, press: false });
        later(GLIDE, () => setCursor({ ...at, press: true }));
        later(GLIDE + 130, () => {
          target.click();
          setCursor({ ...at, press: false });
          setStep((n) => n + 1);
        });
      });
    }
    return () => timers.forEach(clearTimeout);
  }, [playing, visible, step, root]);

  const stop = () => {
    setPlaying(false);
    setCursor(null);
  };
  return {
    playing,
    visible,
    cursor: playing ? cursor : null,
    say: STORY[Math.min(step, STORY.length - 1)].say,
    stop,
    replay: () => {
      resetRef.current();
      setStep(0);
      setPlaying(true);
    },
  };
}
