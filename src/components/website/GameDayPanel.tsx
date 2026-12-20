import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, XAxis, YAxis } from "recharts";
import { ExternalLink } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

type Counts = { higher_lower: number; breakaway: number; pickem: number };
type Prize = {
  code: string; email: string; game: string; kind: string; percent: number | null; won_at: string;
  expires_at: string; used_at: string | null; order_number: string | null;
};
type Stats = {
  on: { higher_lower: boolean; breakaway: boolean; pickem: boolean };
  days: ({ day: string } & Counts)[];
  this_week: Counts;
  last_week: Counts;
  all_time: number;
  first_play: string | null;
  wins: { higher_lower_5: number; higher_lower_10: number; breakaway_rookie: number; breakaway_pro: number };
  prizes: { issued: number; pct5: number; pct10: number; free_card: number; used: number; this_week: number };
  recent_prizes: Prize[];
  mailing_list: number;
};

const GAME_NAMES: Record<string, string> = { higher_lower: "Higher or Lower", breakaway: "Breakaway Run", pickem: "Pick 'Em" };

const chartConfig = {
  higher_lower: { label: "Higher or Lower", color: "hsl(var(--primary))" },
  breakaway: { label: "Breakaway Run", color: "hsl(var(--accent))" },
} satisfies ChartConfig;

function shortDay(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function dateTime(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
}

/**
 * Website → Game Day (0047): turn each game on or off, how many times they're played (by day, this week
 * against last), wins, prize codes handed out and used, and the "new drops" email list size.
 */
export function GameDayPanel({ ownerId, readOnly }: { ownerId: string; readOnly: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const { data: s, isLoading, error } = useQuery({
    queryKey: ["gameDayStats"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_game_day_stats", { p_days: 28 });
      if (error) throw error;
      return data as unknown as Stats;
    },
  });

  const toggle = async (game: "higher_lower" | "breakaway", on: boolean) => {
    setBusy(game);
    try {
      const { data, error } = await supabase
        .from("website_settings")
        .update(game === "higher_lower" ? { game_higher_lower_on: on } : { game_breakaway_on: on })
        .eq("owner_user_id", ownerId)
        .select("owner_user_id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("Only the website owner can change this.");
      await queryClient.invalidateQueries({ queryKey: ["gameDayStats"] });
      toast({ title: on ? `${GAME_NAMES[game]} is on` : `${GAME_NAMES[game]} is off`, description: "The site updates within a minute." });
    } catch (e) {
      toast({ title: "Couldn't change that", description: e instanceof Error ? e.message : "Please try again.", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (error || !s) {
    return <div className="night-game-card p-4 text-muted-foreground md:p-6">Couldn't load Game Day. Pull to refresh or try again.</div>;
  }

  const total = (c: Counts) => c.higher_lower + c.breakaway + c.pickem;
  const thisWeek = total(s.this_week), lastWeek = total(s.last_week);
  const chartData = s.days.map((d) => ({ label: shortDay(d.day), higher_lower: d.higher_lower, breakaway: d.breakaway }));

  return (
    <div className="space-y-4">
      <div className="night-game-card space-y-3 p-4 md:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-foreground">Games on the site</h2>
          <a href="https://www.cssportscards.com/games" target="_blank" rel="noreferrer"
             className="inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-primary">
            Open /games <ExternalLink className="h-4 w-4" />
          </a>
        </div>
        {(["higher_lower", "breakaway"] as const).map((g) => (
          <div key={g} className="flex min-h-[44px] items-center justify-between gap-4">
            <label htmlFor={`game-${g}`} className="flex-1">
              <span className="block font-semibold text-foreground">{GAME_NAMES[g]}</span>
              <span className="text-xs text-muted-foreground">
                {s.on[g] ? "On: anyone can play, 3 runs a day" : "Off: the site says it's taking a break"}
              </span>
            </label>
            <Switch id={`game-${g}`} checked={s.on[g]} disabled={readOnly || busy === g}
                    onCheckedChange={(v) => toggle(g, v)} className="scale-125" />
          </div>
        ))}
        <div className="flex min-h-[44px] items-center justify-between gap-4 opacity-60">
          <span className="flex-1">
            <span className="block font-semibold text-foreground">Pick 'Em</span>
            <span className="text-xs text-muted-foreground">Coming with the NFL playoffs</span>
          </span>
          <Badge variant="outline">Soon</Badge>
        </div>
      </div>

      <div className="night-game-card space-y-4 p-4 md:p-6">
        <h2 className="text-lg font-bold text-foreground">Plays</h2>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div>
            <div className="text-2xl font-bold text-foreground">{thisWeek}</div>
            <div className="text-xs text-muted-foreground">This week</div>
          </div>
          <div>
            <div className="text-2xl font-bold text-foreground">{lastWeek}</div>
            <div className="text-xs text-muted-foreground">Last week</div>
          </div>
          <div>
            <div className="text-2xl font-bold text-foreground">{s.all_time}</div>
            <div className="text-xs text-muted-foreground">
              Since launch{s.first_play ? ` (${dateTime(s.first_play)})` : ""}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-sm">
          {(["higher_lower", "breakaway"] as const).map((g) => (
            <div key={g} className="rounded-md border border-border p-2">
              <div className="font-semibold text-foreground">{GAME_NAMES[g]}</div>
              <div className="text-muted-foreground">
                {s.this_week[g]} this week · {s.last_week[g]} last week
              </div>
            </div>
          ))}
        </div>
        {s.all_time === 0 ? (
          <p className="text-sm text-muted-foreground">No plays yet. Counting starts the first time someone plays.</p>
        ) : (
          <ChartContainer config={chartConfig} className="h-[220px] w-full md:h-[280px]">
            <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeOpacity={0.15} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} interval="preserveStartEnd" />
              <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11 }} allowDecimals={false} width={32} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Bar dataKey="higher_lower" stackId="p" fill="var(--color-higher_lower)" />
              <Bar dataKey="breakaway" stackId="p" fill="var(--color-breakaway)" radius={[2, 2, 0, 0]} />
              <Legend verticalAlign="bottom" height={28}
                      formatter={(v) => <span className="text-xs text-muted-foreground">{chartConfig[v as keyof typeof chartConfig]?.label ?? v}</span>} />
            </BarChart>
          </ChartContainer>
        )}
        <p className="text-xs text-muted-foreground">Last 28 days, Eastern time. Each run counts as one play.</p>
      </div>

      <div className="night-game-card space-y-3 p-4 md:p-6">
        <h2 className="text-lg font-bold text-foreground">Winners and prize codes</h2>
        <div className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
          <Stat label="5 in a row" value={s.wins.higher_lower_5} />
          <Stat label="10 in a row" value={s.wins.higher_lower_10} />
          <Stat label="Rookie TDs" value={s.wins.breakaway_rookie} />
          <Stat label="All-Pro TDs" value={s.wins.breakaway_pro} />
        </div>
        <div className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
          <Stat label="Codes sent" value={s.prizes.issued} sub={`${s.prizes.this_week} this week`} />
          <Stat label="5% / 10%" value={`${s.prizes.pct5} / ${s.prizes.pct10}`} />
          <Stat label="Used in orders" value={s.prizes.used} />
          <Stat label="New-drops email list" value={s.mailing_list} />
        </div>
        <p className="text-xs text-muted-foreground">
          A win counts when a player reaches it, even if they then risked it and lost. Codes are only sent when the
          winner gives an email (one prize per email each week).
        </p>
        {s.recent_prizes.length > 0 && (
          <div className="divide-y divide-border">
            {s.recent_prizes.map((p) => (
              <div key={p.code} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-foreground">{p.code}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {GAME_NAMES[p.game] ?? p.game} · {dateTime(p.won_at)} · {p.email}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{p.kind === "free_card" ? "Free card" : `${Number(p.percent)}%`}</Badge>
                  {p.used_at ? (
                    <Badge className="bg-primary text-primary-foreground">Used{p.order_number ? ` · ${p.order_number}` : ""}</Badge>
                  ) : new Date(p.expires_at) < new Date() ? (
                    <Badge variant="secondary">Expired</Badge>
                  ) : (
                    <Badge variant="secondary">Open until {dateTime(p.expires_at)}</Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div className="rounded-md border border-border p-2 text-center">
      <div className="text-xl font-bold text-foreground">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}
