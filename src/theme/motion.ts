import { LayoutAnimation, reduceMotion } from "nsh";

/** Shared motion duration tokens in milliseconds (see docs/DESIGN.md). */
export const MOTION = {
  fastMs: 120,
  normalMs: 160,
  panelMs: 180,
} as const;

/** Triggers a native layout animation for panel/disclosure toggles while honoring reduced motion. */
export function animatePanelLayout(): void {
  if (reduceMotion()) return;
  LayoutAnimation.configureNext({ duration: MOTION.panelMs });
}
