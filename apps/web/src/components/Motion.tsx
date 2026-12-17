import { domMax, LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";

// What Motion's elements (`m.li`) need above them: the features the app uses, and stillness for
// anyone whose system asks for less motion. Every movement runs once and stops.
export function Motion({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domMax} strict>
      <MotionConfig reducedMotion="user" transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
