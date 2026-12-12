/**
 * Quick questions after a save (0045). The database decides which apply (get_nudges) and does what Colton taps
 * (nudge_act); the app only shows them. See drizzle/migrations/0045_workflow_nudges.sql.
 */
import type { TripPrefill } from "@/lib/todo";

export type NudgeEvent = "card_saved" | "sale_saved" | "lot_saved" | "show_saved";

export type NudgeCard = {
  id: string;
  player: string;
  line: string | null;
  price: number | null;
  photo: string | null;
};

export type WantedChoice = { sport: string; positions: string[] };

export type Nudge = {
  nudge: "feature" | "headliner" | "replace_headliner" | "replace_featured" | "welcome" | "wanted" | "drive" | "plan_show";
  ref: string;
  title: string;
  body: string;
  /** feature / headliner: the card just saved */
  card?: NudgeCard;
  /** replace_headliner / replace_featured: up to 3 cards to pick from */
  picks?: NudgeCard[];
  /** wanted */
  player?: string;
  choices?: WantedChoice[];
  /** drive */
  trip?: TripPrefill;
  /** plan_show */
  show_id?: string;
};

/** Plain words for nudge_act errors. */
export function nudgeError(message: string | undefined): string {
  if (!message) return "Please try again.";
  if (message.includes("FEATURED_FULL")) return "All 6 Featured spots are taken. Take one off in Website → Featured first.";
  if (message.includes("CARD_NOT_ON_SHOP")) return "That card isn't on Shop the Case any more.";
  if (message.includes("POSITION_REQUIRED")) return "Pick a position first.";
  if (message.includes("NUDGE_NOT_FOUND")) return "This question has expired.";
  return "Please try again.";
}

export const money = (n: number | null | undefined) => (n == null ? "" : `$${Number(n).toFixed(2)}`);
