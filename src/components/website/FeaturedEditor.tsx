import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ImageIcon, Loader2, Search, Sparkles, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

/** Most cards the website's Featured row shows (js/shop-config.js featured.count on cssportscards.com). */
export const FEATURED_MAX = 6;

type FeatCard = {
  id: string;
  player_name: string;
  year: string | null;
  card_details: Record<string, unknown> | null;
  asking_price: number | null;
  photo_front_url: string | null;
  website_featured_at: string | null;
};

const CARD_COLS = "id, player_name, year, card_details, asking_price, photo_front_url, website_featured_at";

function cardLine(c: FeatCard): string {
  const d = (c.card_details || {}) as Record<string, string | null>;
  return [c.year, d.brand, d.set, d.parallel].map((v) => (v ?? "").toString().trim()).filter(Boolean).join(" ");
}

function money(n: number | null): string {
  return n == null ? "" : `$${Number(n).toFixed(2)}`;
}

/**
 * Featured (EndZone 0044, 10 Dec 2026): Colton picks up to 6 Shop the Case cards for the animated Featured row
 * at the top of cssportscards.com/shop (foil shine, tilt, front/back flip). Tap a card to feature it, tap again
 * to take it off; each tap saves right away. The row shows them in the order he picked them. A featured card
 * that sells, leaves the website or moves to the Bargain Bin drops off the row by itself.
 */
export function FeaturedEditor({ ownerId, readOnly }: { ownerId: string; readOnly: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const key = ["websiteFeatured", ownerId];
  const { data: caseCards = [], isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("show_cards")
        .select(CARD_COLS)
        .eq("user_id", ownerId)
        .eq("status", "available")
        .eq("show_on_website", true)
        .eq("in_bargain_bin", false)
        .gte("asking_price", 10)
        .order("asking_price", { ascending: false });
      if (error) throw error;
      return (data || []) as FeatCard[];
    },
  });

  const featured = useMemo(
    () =>
      caseCards
        .filter((c) => c.website_featured_at)
        .sort((a, b) => String(a.website_featured_at).localeCompare(String(b.website_featured_at))),
    [caseCards],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return caseCards;
    return caseCards.filter((c) => `${c.player_name} ${cardLine(c)}`.toLowerCase().includes(q));
  }, [caseCards, search]);

  const full = featured.length >= FEATURED_MAX;

  const setFeatured = async (c: FeatCard, on: boolean) => {
    if (readOnly || busyId) return;
    if (on && full) {
      toast({ title: `Up to ${FEATURED_MAX} featured cards`, description: "Take one off first, then pick this one." });
      return;
    }
    setBusyId(c.id);
    try {
      const { error } = await supabase
        .from("show_cards")
        .update({ website_featured_at: on ? new Date().toISOString() : null })
        .eq("id", c.id)
        .eq("user_id", ownerId);
      if (error) throw error;
      toast({
        title: on ? `${c.player_name} featured` : `${c.player_name} taken off Featured`,
        description: "Live on the Shop page within a minute.",
      });
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      console.error("Featured save failed", e);
      toast({ title: "Not saved", description: "Please try again.", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  if (isLoading) return <Skeleton className="h-40 w-full" />;

  return (
    <div className="space-y-4">
      <div className="night-game-card space-y-3 p-4 md:p-6" data-testid="featured-now">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-lg font-bold text-foreground">Featured on the Shop page</h2>
          <span className="text-sm font-semibold text-muted-foreground">
            {featured.length} of {FEATURED_MAX}
          </span>
        </div>
        {featured.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing featured yet, so the Featured row is hidden. Pick cards below.
          </p>
        ) : (
          <ul className="space-y-2">
            {featured.map((c, i) => (
              <li key={c.id} className="flex items-center gap-3 rounded-lg border border-border p-2">
                <span className="w-5 flex-none text-center text-sm font-bold text-muted-foreground">{i + 1}</span>
                {c.photo_front_url ? (
                  <img src={c.photo_front_url} alt="" className="h-16 w-12 flex-none rounded object-cover" />
                ) : (
                  <div className="flex h-16 w-12 flex-none items-center justify-center rounded bg-muted">
                    <ImageIcon className="h-5 w-5 text-muted-foreground" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold text-foreground">{c.player_name}</p>
                  <p className="truncate text-xs text-muted-foreground">{cardLine(c)}</p>
                  <p className="text-sm font-semibold text-foreground">{money(c.asking_price)}</p>
                </div>
                {!readOnly && (
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-11 w-11 flex-none"
                    aria-label={`Take ${c.player_name} off Featured`}
                    disabled={!!busyId}
                    onClick={() => setFeatured(c, false)}
                  >
                    {busyId === c.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {!readOnly && (
        <div className="night-game-card space-y-4 p-4 md:p-6">
          <div>
            <h2 className="text-lg font-bold text-foreground">Pick featured cards</h2>
            <p className="text-sm text-muted-foreground">
              Tap a card to feature it, tap again to take it off. Any card in Shop the Case, up to {FEATURED_MAX}.
              Cards with a back photo also flip over on the site.
            </p>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search player, set, parallel"
              className="min-h-[44px] pl-9"
            />
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {caseCards.length === 0 ? "No cards are in Shop the Case yet." : "No cards match."}
            </p>
          ) : (
            <div className="grid max-h-[480px] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3" data-testid="featured-choices">
              {shown.map((c) => {
                const on = !!c.website_featured_at;
                const blocked = !on && full;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setFeatured(c, !on)}
                    aria-pressed={on}
                    disabled={!!busyId}
                    className={`relative flex min-h-[44px] flex-col rounded-lg border-2 p-2 text-left transition ${
                      on
                        ? "border-[hsl(var(--accent))] bg-[hsl(var(--accent))]/10"
                        : blocked
                          ? "border-border opacity-50"
                          : "border-border hover:border-muted-foreground"
                    }`}
                  >
                    {on && (
                      <span className="absolute right-1 top-1 rounded-full bg-[hsl(var(--accent))] p-0.5 text-accent-foreground">
                        <Check className="h-4 w-4" />
                      </span>
                    )}
                    {busyId === c.id && (
                      <span className="absolute left-1 top-1 rounded-full bg-background/80 p-0.5">
                        <Loader2 className="h-4 w-4 animate-spin" />
                      </span>
                    )}
                    {c.photo_front_url ? (
                      <img src={c.photo_front_url} alt="" className="mb-2 h-32 w-full rounded object-cover" loading="lazy" />
                    ) : (
                      <div className="mb-2 flex h-32 w-full items-center justify-center rounded bg-muted">
                        <ImageIcon className="h-6 w-6 text-muted-foreground" />
                      </div>
                    )}
                    <span className="text-sm font-semibold leading-tight text-foreground">{c.player_name}</span>
                    <span className="text-xs leading-tight text-muted-foreground">{cardLine(c)}</span>
                    <span className="mt-1 flex items-center gap-1 text-sm font-semibold text-foreground">
                      {money(c.asking_price)}
                      {on && <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--accent))]" aria-hidden="true" />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
