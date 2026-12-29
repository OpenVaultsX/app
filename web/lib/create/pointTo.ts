import { prefersReducedMotion } from '@/lib/utils/motion';

/** Where the create form can send the leader: a block of the settings, or the one field that is missing in it. */
export const spotId = (spot: string) => `create-${spot}`;

/** Brings a part of the form into view, puts the cursor in its first field and outlines the part for a moment. */
export function pointTo(spot: string) {
  const part = document.getElementById(spotId(spot));
  if (!part) return;
  const first = (selector: string) => part.querySelector<HTMLElement>(selector);
  const field = part.matches('input')
    ? part
    : (first('[data-first]') ?? first('input:checked, input[type=range], select') ?? first('button'));
  part.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  field?.focus({ preventScroll: true });
  part.animate(
    [
      { outline: '2px solid var(--color-accent)', outlineOffset: '8px' },
      { outline: '2px solid transparent', outlineOffset: '8px' },
    ],
    { duration: 1400, easing: 'ease-in' },
  );
}
