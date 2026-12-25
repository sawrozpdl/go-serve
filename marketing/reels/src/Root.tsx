import { Composition } from 'remotion';
import { Kept } from '../films/kept/Film';
import { Net } from '../films/net/Film';
import { Momo } from '../films/momo/Film';
import { Khata } from '../films/khata/Film';
import { Room } from '../films/room/Film';
import films from './films.json';

const parts = { kept: Kept, net: Net, momo: Momo, khata: Khata, room: Room };

export const Root = () => (
  <>
    {films.map((f) => (
      <Composition key={f.id} id={f.id} component={parts[f.id as keyof typeof parts]} durationInFrames={f.frames} fps={30} width={1080} height={1920} />
    ))}
  </>
);
