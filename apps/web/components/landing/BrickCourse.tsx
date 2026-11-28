import s from "./BrickCourse.module.css";

/** A course of bricks in running bond: the stripe of this site. Decorative. `crooked` lays a few of them badly. */
export function BrickCourse({ rows = 2, count = 40, size = "regular", crooked = false, className = "" }: { rows?: 1 | 2; count?: number; size?: "regular" | "small"; crooked?: boolean; className?: string }) {
  return (
    <div className={`${s.course} ${className}`} data-size={size} data-crooked={crooked ? "" : undefined} aria-hidden="true">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className={s.row}>
          {Array.from({ length: count }, (_, b) => <span key={b} />)}
        </div>
      ))}
    </div>
  );
}
