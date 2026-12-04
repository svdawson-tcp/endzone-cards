// EndZone → Website → Wanted Now: how The Collector's Vault is doing (migration 0041, get_vault_summary).
// Read-only. Colton and mentors see member counts, last-30-day activity, and the players members chase most,
// which is his buy list. No collector names or emails are shown here.
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";

type Summary = {
  members: number; members_30d: number; pending: number; digest_on: number; saves_30d: number;
  prompts_30d: number; digests_30d: number; wanted_clicks_30d: number;
  top_players: { name: string; collectors: number }[];
};

export function VaultSummary() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["vaultSummary"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_vault_summary");
      if (error) throw error;
      return data as unknown as Summary;
    },
  });

  if (isLoading) return <Skeleton className="mb-4 h-32 w-full bg-muted/20" />;
  if (error || !data) return null;

  const stats: [string, number][] = [
    ["Vault members", data.members],
    ["New (30 days)", data.members_30d],
    ["Getting emails", data.digest_on],
    ["Cards saved (30 days)", data.saves_30d],
    ["Asked to join (30 days)", data.prompts_30d],
    ["Wanted Now taps (30 days)", data.wanted_clicks_30d],
  ];
  return (
    <div className="night-game-card mb-4 space-y-4 p-4 md:p-6" data-testid="vault-summary">
      <div>
        <h2 className="text-lg font-bold uppercase tracking-wide">The Collector's Vault</h2>
        <p className="text-sm text-muted-foreground">
          Shoppers who saved their PC on the site.{data.pending > 0 ? ` ${data.pending} signed up but haven't opened their email link yet.` : ""}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map(([label, n]) => (
          <div key={label} className="rounded-md border border-border p-3">
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-bold">{n}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h3 className="form-label">Buy list: players members chase</h3>
        {data.top_players.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No members yet. Players show here as shoppers save their PC.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border/50">
            {data.top_players.map((p) => (
              <li key={p.name} className="flex min-h-[44px] items-center justify-between gap-3 py-2">
                <span className="font-semibold">{p.name}</span>
                <span className="text-sm text-muted-foreground">{p.collectors} {p.collectors === 1 ? "member" : "members"}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">Players with 2+ members show on the site's Wanted Now list automatically, with the count.</p>
      </div>
    </div>
  );
}
