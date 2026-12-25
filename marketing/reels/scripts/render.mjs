// node scripts/render.mjs <film|all> [--draft]
// Makes the sound from the score, renders, and collects the text boxes for the checks.
// The sound maker and the checks come from the UMD skill: set UMD to its folder.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const UMD = process.env.UMD;
const [which = 'all', ...flags] = process.argv.slice(2);
const draft = flags.includes('--draft');
const films = JSON.parse(readFileSync('src/films.json', 'utf8')).filter((f) => which === 'all' || f.id === which);
mkdirSync('public/sfx', { recursive: true });
mkdirSync('out', { recursive: true });
for (const { id, frames } of films) {
  const audio = `public/sfx/${id}.m4a`;
  if (UMD) {
    const { elements } = JSON.parse(readFileSync(`films/${id}/score.json`, 'utf8'));
    const events = elements.filter((e) => e.sound).map(({ startFrame, frames: n, sound: { at, ...s } }) => ({ ...s, at: Math.max(0.05, (startFrame + n * at) / 30) }));
    writeFileSync(`out/${id}.sounds.json`, JSON.stringify({ seconds: frames / 30, events }));
    execFileSync('node', [`${UMD}/tools/sound-kit.mjs`, `out/${id}.sounds.json`, '--out', `out/${id}.fx.wav`, '--mix', `out/${id}.mix.wav`, '--lufs', '-18'], { stdio: 'inherit' });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `out/${id}.mix.wav`, '-c:a', 'aac', '-b:a', '192k', audio]);
  } else if (!existsSync(audio)) throw new Error('set UMD to the skill folder: there is no sound yet');
  const out = draft ? `out/${id}.draft.mp4` : `out/${id}.mp4`;
  rmSync(out, { force: true });
  const args = ['remotion', 'render', 'src/index.ts', id, out, '--log=verbose', '--concurrency=6', ...(draft ? ['--scale=0.5', '--crf=30'] : ['--crf=17', '--pixel-format=yuv420p'])];
  const r = spawnSync('npx', args, { encoding: 'utf8', maxBuffer: 1 << 30 });
  writeFileSync(`out/${id}.log`, r.stdout + r.stderr);
  if (r.status !== 0) throw new Error(`${id} failed:\n${(r.stdout + r.stderr).split('\n').filter((l) => /error/i.test(l)).slice(0, 8).join('\n')}`);
  const clipped = new Map((r.stdout + r.stderr).split('\n').filter((l) => l.includes('CLIPPED')).map((l) => l.match(/CLIPPED (\S+) at frame (\d+)/)).filter(Boolean).map((m) => [m[1], m[2]]));
  if (clipped.size) { console.log(`${id}: text cut off: ${[...clipped].map(([k, f]) => `${k} (last at ${f})`).join(', ')}`); process.exitCode = 1; }
  if (UMD) execFileSync('node', [`${UMD}/tools/collect-boxes.mjs`, `out/${id}.log`, '--out', `films/${id}/boxes.json`, '--safe', 'reels', '--min-height', '1.8', '--allow', `films/${id}/allow.json`], { stdio: 'inherit' });
  console.log(`${out} done`);
}
