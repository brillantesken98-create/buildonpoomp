import type { Metadata } from "next";
import Link from "next/link";
import { BrickMark } from "@/components/Logo";
import s from "@/components/landing/NotFound.module.css";

export const metadata: Metadata = {
  title: "404, this brick fell off",
  description: "There is no page at this address on build on poomp.",
};

export default function NotFound() {
  return (
    <section className={`wrap ${s.lost}`} aria-labelledby="lost-title">
      <div className={s.mark} aria-hidden="true"><BrickMark size={120} /></div>
      <h1 id="lost-title" className="display">this brick fell off</h1>
      <p className="lead">404. there is no page at this address. we checked twice, because the first time we forgot what we were looking for.</p>
      <ul className={s.links}>
        <li><Link className="button" href="/">Back to the start</Link></li>
        <li><Link className="link-plain" href="/coins">see the coins</Link></li>
        <li><Link className="link-plain" href="/launch">launch a coin</Link></li>
      </ul>
    </section>
  );
}
