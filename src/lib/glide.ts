// The 3D preview glides on after a turn. OrbitControls takes a fixed share of what is left with every picture, so the
// glide lasted 340 pictures: 5 seconds at 60 a second, half of that at 120, and half a minute on a slow device (Dec 2026).
// Here the share follows the time since the last picture, so it lasts as long on every screen as it did at 60.
const SHARE = 0.05; // of OrbitControls, for each 60th of a second
/** After a longer gap (another tab, a stall) it goes on from where it was, without a jump. */
const LONGEST = 0.2;

export function glideStep(ms: number): { seconds: number; share: number } {
  const seconds = Math.min(Math.max(ms / 1000, 0), LONGEST);
  return { seconds, share: 1 - (1 - SHARE) ** (seconds * 60) };
}
