import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { FormSkeleton } from "@/components/launch/FormSkeleton";
import { LaunchForm } from "@/components/launch/LaunchForm";
import { PageTransition } from "@/components/PageTransition";
import ui from "@/components/coin/ui.module.css";
import { CONFIG } from "@/lib/config";
import { LAUNCH_ENABLED, initialValues } from "@/lib/launch";
import { databaseConfigured } from "@/lib/server/db";

export const metadata: Metadata = {
  title: "Launch a coin",
  description: LAUNCH_ENABLED
    ? `Launch a pump.fun coin whose creator fees follow rules you pick: buyback and burn, holder rewards, creator payout, and an optional locked dev buy. This site is pointed at ${CONFIG.cluster}.`
    : "Set up a pump.fun coin whose creator fees follow rules you pick: buyback and burn, holder rewards, creator payout, and an optional locked dev buy. Devnet preview: the form checks everything and signs nothing yet.",
  alternates: { canonical: "/launch" },
};

type Query = Promise<{ [key: string]: string | string[] | undefined }>;

/** Reads the query string and the clock at request time, then hands the form its starting values. */
async function Prefilled({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  await connection();
  const today = new Date().toISOString();
  // A launch stores its picture and description in the platform's database first, so without one the form stays a preview.
  return <LaunchForm initial={initialValues(query)} today={today} enabled={LAUNCH_ENABLED && databaseConfigured()} />;
}

// Screen question: what exactly will this launch sign, and does every part of it pass?
export default function LaunchPage({ searchParams }: { searchParams: Query }) {
  return (
    <PageTransition>
    <div data-screen className={ui.screen}>
      <header className={ui.titleRow}>
        <div className={ui.titleText}>
          <h1 className={ui.title}>Launch a coin</h1>
          <p className={ui.finding}>
            {LAUNCH_ENABLED
              ? <>Three boxes to fill in, one list to read, one wallet. The coin is a normal pump.fun coin; the rules are the part you add. <strong>This is {CONFIG.cluster}.</strong></>
              : <>Three boxes to fill in and one list to read. <strong>Nothing gets signed today:</strong> this is a devnet preview and launching is not switched on yet.</>}
          </p>
        </div>
      </header>
      <Suspense fallback={<FormSkeleton />}>
        <Prefilled searchParams={searchParams} />
      </Suspense>
    </div>
    </PageTransition>
  );
}
