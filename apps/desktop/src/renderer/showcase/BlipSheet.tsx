import { BlipFigure } from '../companion/BlipFigure';
import {
  activityPoses,
  asleepPose,
  expressions,
  reactionPoses,
  type Pose,
} from '../companion/poses';

const groups: { title: string; poses: Record<string, Pose> }[] = [
  { title: 'Expressions', poses: expressions },
  {
    title: 'App states',
    poses: {
      listening: activityPoses.listening,
      recording: activityPoses.recording,
      quiet: activityPoses.quiet,
      asleep: asleepPose,
    },
  },
  { title: 'Reactions', poses: reactionPoses },
];

/** BLIP's character model sheet, drawn from the poses the companion uses. */
export function BlipSheet() {
  return (
    <section className="tm-showcase-section" aria-labelledby="blip-sheet">
      <h2 id="blip-sheet">BLIP</h2>
      {groups.map(({ title, poses }) => (
        <div key={title}>
          <h3>{title}</h3>
          <ul className="tm-showcase-blip">
            {Object.entries(poses).map(([name, pose]) => (
              <li key={name}>
                <BlipFigure pose={pose} />
                <span>{name}</span>
              </li>
            ))}
            {title === 'App states' && (
              <li>
                <BlipFigure stance="sit" />
                <span>sitting</span>
              </li>
            )}
          </ul>
        </div>
      ))}
    </section>
  );
}
