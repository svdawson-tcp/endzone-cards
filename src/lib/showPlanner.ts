// Show Planner (0042): shapes shared by the planner pages. The plan is built by the show-plan edge function
// and saved in show_plans.plan; Colton can tick checklist items and edit wording before approving.

export type ChecklistItem = { group: string; text: string; done?: boolean };

export type PlanFact = { label: string; value: string; source_url: string | null; sure: boolean };

export type TimelineItem = {
  days_before: number; // 14, 7, 2, 1 (night before), 0 (show day), -1 (day after)
  title: string;
  notes: string;
  facebook: string;
  instagram: string;
};

export type ShowPlanContent = {
  summary: string;
  facts: PlanFact[];
  ask_promoter: string[];
  checklist: ChecklistItem[];
  popular_buys: string[];
  giveaway: { idea: string; sign_text: string };
  timeline: TimelineItem[];
};

export type ShowPlanAnswers = {
  table_number?: string;
  table_paid?: "yes" | "no" | "";
  helper?: "yes" | "no" | "";
  bringing?: string[];
  prize?: string;
  notes?: string;
};

export type ShowPlanRow = {
  id: string;
  website_show_id: string;
  user_id: string;
  status: "draft" | "approved";
  answers: ShowPlanAnswers;
  plan: ShowPlanContent | null;
  sources: { url: string; title: string }[];
  generated_at: string | null;
  approved_at: string | null;
};

export type TableShow = {
  id: string;
  user_id: string;
  name: string;
  location: string | null;
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  link: string | null;
  kind: string;
};

export const BRINGING_OPTIONS = ["Showcase cards", "Bargain Bin", "Vintage", "Graded slabs", "Pokémon", "Marvel / Disney"] as const;

/** Which day a timeline item lands on, matching approve_show_plan (the day after counts from the end date). */
export function dueDate(show: Pick<TableShow, "start_date" | "end_date">, daysBefore: number): string {
  const base = daysBefore < 0 ? show.end_date ?? show.start_date : show.start_date;
  const d = new Date(`${base}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - daysBefore);
  return d.toISOString().slice(0, 10);
}

export function whenLabel(daysBefore: number): string {
  if (daysBefore === -1) return "Day after";
  if (daysBefore === 0) return "Show day";
  if (daysBefore === 1) return "Night before";
  return `${daysBefore} days before`;
}

export const fmtDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export function showDates(show: Pick<TableShow, "start_date" | "end_date">): string {
  return show.end_date && show.end_date !== show.start_date ? `${fmtDay(show.start_date)} – ${fmtDay(show.end_date)}` : fmtDay(show.start_date);
}

export function todayET(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

/** Group checklist items by their group, keeping first-seen order. Indexes point into the original array. */
export function groupChecklist(items: ChecklistItem[]): { group: string; rows: { item: ChecklistItem; index: number }[] }[] {
  const out: { group: string; rows: { item: ChecklistItem; index: number }[] }[] = [];
  items.forEach((item, index) => {
    let g = out.find((x) => x.group === item.group);
    if (!g) {
      g = { group: item.group, rows: [] };
      out.push(g);
    }
    g.rows.push({ item, index });
  });
  return out;
}

export const PLAN_ERRORS: Record<string, string> = {
  month_limit: "This month's plan builds are used up. Try again next month, or ask Scott to raise the limit.",
  show_day_limit: "This show's plan was rebuilt 3 times today. Try again tomorrow.",
  not_a_table_show: "Show Planner is for shows where you have a table.",
  not_allowed: "Only Colton can build plans for his shows.",
};
