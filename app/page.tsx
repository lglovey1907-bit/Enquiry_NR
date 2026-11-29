import type { Metadata } from "next";
import LiveBoard from "@/components/LiveBoard";
import { requireApproved } from "@/lib/auth";
import type { BoardStation } from "@/lib/stations";
import "./board.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Current Booking Board · Delhi Division",
  description: "Live current-booking seats by station, train, destination and class",
};

/** One address for every station's live board. Sign-in required; staff see only their own station. */
export default async function HomePage() {
  const { supabase } = await requireApproved();
  const { data } = await supabase.rpc("my_stations");
  return <LiveBoard stations={(data ?? []) as BoardStation[]} />;
}
