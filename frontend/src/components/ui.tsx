import { animate, motion, useInView, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="#18181b" />
      <rect x="7" y="7" width="18" height="18" rx="3.5" fill="none" stroke="#94faf0" strokeWidth="2" />
      <path d="M11 21V11l5 6 5-6v10" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Arrow() {
  return (
    <svg className="arrow" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Check({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden>
      <path d="M2.5 6.3l2.4 2.4 4.6-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Fades and lifts its children in when they scroll into view. */
export function Reveal({
  children,
  delay = 0,
  y = 24,
  style,
  className,
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  style?: CSSProperties;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      style={style}
      initial={reduce ? false : { opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-80px" }}
      transition={{ duration: 0.7, delay, ease: [0.2, 0.8, 0.2, 1] }}
    >
      {children}
    </motion.div>
  );
}

/** A number that counts up when it first appears. */
export function CountUp({ to, decimals = 0, duration = 1.2 }: { to: number; decimals?: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const v = useMotionValue(reduce ? to : 0);
  const text = useTransform(v, (n) => n.toFixed(decimals));
  useEffect(() => {
    if (inView && !reduce) {
      const c = animate(v, to, { duration, ease: [0.2, 0.8, 0.2, 1] });
      return () => c.stop();
    }
  }, [inView, to, duration, reduce, v]);
  return <motion.span ref={ref}>{text}</motion.span>;
}

/** Card whose edge picks up a soft light that follows the pointer. */
export function GlowCard({ children, className = "", style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div
      className={`glow ${className}`}
      style={style}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
      }}
    >
      {children}
    </div>
  );
}

const GLYPHS = "0123456789abcdef";

/** Hex that scrambles into place, like a hash being computed. */
export function ScrambleHex({ value, run }: { value: string; run: boolean }) {
  const reduce = useReducedMotion();
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!run || reduce) {
      setText(value);
      return;
    }
    let frame = 0;
    const total = 28;
    const id = setInterval(() => {
      frame++;
      const settled = Math.floor((frame / total) * value.length);
      setText(
        value
          .split("")
          .map((c, i) => (i < settled ? c : GLYPHS[Math.floor(Math.random() * 16)]))
          .join(""),
      );
      if (frame >= total) {
        clearInterval(id);
        setText(value);
      }
    }, 28);
    return () => clearInterval(id);
  }, [value, run, reduce]);
  return <>{text}</>;
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="Loading" />;
}
