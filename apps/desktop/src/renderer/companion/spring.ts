/** A damped spring. Every moving part of BLIP follows its target with one. */
export interface Spring {
  value: number;
  velocity: number;
  target: number;
  stiffness: number;
  damping: number;
}

/** Long gaps are cut, so a paused page never makes a spring explode. */
const longestStep = 0.12;
const substep = 1 / 120;

export function createSpring(
  value: number,
  stiffness: number,
  damping: number,
): Spring {
  return { value, velocity: 0, target: value, stiffness, damping };
}

export function stepSpring(spring: Spring, seconds: number): void {
  let left = Math.min(seconds, longestStep);
  while (left > 0) {
    const dt = Math.min(left, substep);
    const force =
      (spring.target - spring.value) * spring.stiffness -
      spring.velocity * spring.damping;
    spring.velocity += force * dt;
    spring.value += spring.velocity * dt;
    left -= dt;
  }
}

/** Puts the spring at rest on its target, for reduced motion. */
export function settleSpring(spring: Spring): void {
  spring.value = spring.target;
  spring.velocity = 0;
}

export function isSettled(spring: Spring, tolerance: number): boolean {
  return (
    Math.abs(spring.target - spring.value) < tolerance &&
    Math.abs(spring.velocity) < tolerance * 10
  );
}
