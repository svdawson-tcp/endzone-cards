import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, Car, Check, Gift, ImageIcon, Loader2, Sparkles, Star, Target } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { TripDialog } from "@/components/todo/TripDialog";
import { cn } from "@/lib/utils";
import { money, nudgeError, type Nudge, type NudgeCard, type NudgeEvent } from "@/lib/nudges";
import type { TripPrefill } from "@/lib/todo";

type AskNudges = (event: NudgeEvent, ref: string | null | undefined) => void;

const NudgeContext = createContext<AskNudges>(() => {});

/** Call after a save: shows any quick questions that apply (Feature this card? Did you drive? …). Never throws. */
export function useAskNudges(): AskNudges {
  return useContext(NudgeContext);
}

const ICONS: Record<Nudge["nudge"], typeof Star> = {
  feature: Sparkles,
  headliner: Star,
  replace_headliner: Star,
  replace_featured: Sparkles,
  welcome: Gift,
  wanted: Target,
  drive: Car,
  plan_show: CalendarCheck,
};

function CardThumb({ card, className }: { card: NudgeCard; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      <div className="h-16 w-12 shrink-0 overflow-hidden rounded border border-border bg-muted">
        {card.photo ? (
          <img src={card.photo} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <ImageIcon className="m-auto mt-5 h-5 w-5 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 text-left">
        <div className="truncate font-semibold text-foreground">{card.player}</div>
        {card.line && <div className="truncate text-sm text-muted-foreground">{card.line}</div>}
        {card.price != null && <div className="text-sm font-semibold text-foreground">{money(card.price)}</div>}
      </div>
    </div>
  );
}

/**
 * Hosts the quick-question sheet for the whole app (0045). A page saves, navigates as usual, then calls
 * askNudges(event, id); the sheet opens over the next page only if something applies. Colton's rules (12 Dec 2026):
 * after the save, one tap, always skippable. Closing the sheet = "Not now" for whatever is left. Nothing in mentor view.
 */
export function NudgeProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isViewingAsMentor } = useMentorAccess();
  const [items, setItems] = useState<Nudge[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [sportPick, setSportPick] = useState<Record<string, string>>({});
  const [newPos, setNewPos] = useState<Record<string, string>>({});
  const [trip, setTripState] = useState<{ nudge: Nudge; prefill: TripPrefill } | null>(null);
  // The sheet steps aside while the drive dialog is open; closing it then must not count as "Not now".
  const tripOpen = useRef(false);
  const setTrip = (t: { nudge: Nudge; prefill: TripPrefill } | null) => {
    tripOpen.current = !!t;
    setTripState(t);
  };
  const asking = useRef(false);

  const keyOf = (n: Nudge) => `${n.nudge}:${n.ref}`;
  const remove = (n: Nudge) => setItems((prev) => prev.filter((x) => keyOf(x) !== keyOf(n)));

  const ask = useCallback<AskNudges>(
    (event, ref) => {
      if (!ref || isViewingAsMentor || asking.current) return;
      asking.current = true;
      // A short pause so the page we're going to has painted before the sheet slides up.
      window.setTimeout(async () => {
        try {
          const { data, error } = await supabase.rpc("get_nudges", { p_event: event, p_ref: ref });
          if (error) throw error;
          const list = ((data || []) as unknown as Nudge[]).filter((n) => n && n.nudge && n.ref);
          if (list.length) setItems((prev) => [...prev, ...list.filter((n) => !prev.some((p) => keyOf(p) === keyOf(n)))]);
        } catch (e) {
          // Quick questions are extras: a failure here never gets in the way of the save that just happened.
          console.error("get_nudges failed", e);
        } finally {
          asking.current = false;
        }
      }, 350);
    },
    [isViewingAsMentor],
  );

  const refresh = () => {
    ["todo", "websiteFeatured", "websiteHeadliner", "websiteHeadlinerChoices", "websiteWanted", "show_cards", "trips", "mileageSummary"].forEach((k) =>
      queryClient.invalidateQueries({ queryKey: [k] }),
    );
  };

  const act = async (
    n: Nudge,
    outcome: "done" | "skip",
    extra: { card?: string; note?: string; sport?: string; position?: string } = {},
    doneMessage?: string,
  ) => {
    setBusy(keyOf(n));
    try {
      const { error } = await supabase.rpc("nudge_act", {
        p_nudge: n.nudge,
        p_ref: n.ref,
        p_outcome: outcome,
        p_card: extra.card,
        p_note: extra.note,
        p_sport: extra.sport,
        p_position: extra.position,
      });
      if (error) throw error;
      remove(n);
      if (outcome === "done") {
        if (doneMessage) toast({ title: doneMessage });
        refresh();
      }
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : (e as { message?: string })?.message;
      if (outcome === "done") toast({ title: "Not saved", description: nudgeError(message), variant: "destructive" });
      else remove(n); // a failed "Not now" isn't worth bothering him about
      return false;
    } finally {
      setBusy(null);
    }
  };

  const closeAll = () => {
    const left = items;
    setItems([]);
    left.forEach((n) => {
      void supabase.rpc("nudge_act", { p_nudge: n.nudge, p_ref: n.ref, p_outcome: "skip" });
    });
  };

  const notNow = (n: Nudge, label = "Not now") => (
    <Button variant="ghost" className="min-h-[44px] text-muted-foreground" disabled={!!busy} onClick={() => act(n, "skip")}>
      {label}
    </Button>
  );

  const body = (n: Nudge) => {
    const k = keyOf(n);
    const working = busy === k;
    switch (n.nudge) {
      case "feature":
        return (
          <>
            {n.card && <CardThumb card={n.card} />}
            <div className="grid grid-cols-2 gap-2">
              {notNow(n)}
              <Button className="min-h-[44px] bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={!!busy}
                onClick={() => act(n, "done", {}, `${n.card?.player ?? "Card"} featured. Live on the Shop page within a minute.`)}
                data-testid="nudge-feature">
                {working ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />} Feature it
              </Button>
            </div>
          </>
        );
      case "headliner":
        return (
          <>
            {n.card && <CardThumb card={n.card} />}
            <Input
              value={notes[k] ?? ""}
              onChange={(e) => setNotes((p) => ({ ...p, [k]: e.target.value }))}
              maxLength={160}
              placeholder="One line about it (optional)"
              className="min-h-[44px]"
              aria-label="Why it's the headliner"
            />
            <div className="grid grid-cols-2 gap-2">
              {notNow(n)}
              <Button className="min-h-[44px] bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={!!busy}
                onClick={() => act(n, "done", { note: notes[k] }, `${n.card?.player ?? "Card"} is the Weekly Headliner.`)}
                data-testid="nudge-headliner">
                {working ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Star className="mr-2 h-4 w-4" />} Use as Headliner
              </Button>
            </div>
          </>
        );
      case "replace_headliner":
      case "replace_featured":
        return (
          <>
            <div className="grid min-w-0 grid-cols-1 gap-2" data-testid="nudge-picks">
              {(n.picks || []).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    act(n, "done", { card: c.id },
                      n.nudge === "replace_headliner" ? `${c.player} is the Weekly Headliner.` : `${c.player} featured.`)
                  }
                  className="flex min-h-[64px] w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-border bg-card p-2 text-left hover:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  <CardThumb card={c} className="min-w-0 flex-1" />
                  <Check className="h-5 w-5 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
            {notNow(n, "Not now, I'll pick later")}
          </>
        );
      case "welcome":
        return (
          <Button className="min-h-[44px] w-full bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={!!busy}
            onClick={() => act(n, "done")} data-testid="nudge-welcome">
            <Check className="mr-2 h-4 w-4" /> Got it
          </Button>
        );
      case "wanted": {
        const choices = n.choices || [];
        const sport = sportPick[k] ?? choices[0]?.sport ?? "Other";
        const positions = choices.find((c) => c.sport === sport)?.positions ?? [];
        return (
          <>
            {choices.length > 1 && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Which list">
                {choices.map((c) => (
                  <Button key={c.sport} type="button" size="sm" variant={c.sport === sport ? "default" : "outline"}
                    className="min-h-[44px]" onClick={() => setSportPick((p) => ({ ...p, [k]: c.sport }))}>
                    {c.sport}
                  </Button>
                ))}
              </div>
            )}
            <p className="text-sm font-semibold text-foreground">Tap his position to add him:</p>
            <div className="flex flex-wrap gap-2" data-testid="nudge-positions">
              {positions.map((pos) => (
                <Button key={pos} type="button" variant="outline" className="min-h-[44px]" disabled={!!busy}
                  onClick={() => act(n, "done", { sport, position: pos }, `${n.player} added to Most Wanted (${pos}).`)}>
                  {pos}
                </Button>
              ))}
            </div>
            <div className="flex gap-2">
              <Input
                value={newPos[k] ?? ""}
                onChange={(e) => setNewPos((p) => ({ ...p, [k]: e.target.value }))}
                maxLength={40}
                placeholder={positions.length ? "Or type a new position" : "Position, like Quarterbacks"}
                className="min-h-[44px]"
                aria-label="New position"
              />
              <Button type="button" variant="outline" className="min-h-[44px] shrink-0" disabled={!!busy || !(newPos[k] ?? "").trim()}
                onClick={() => act(n, "done", { sport, position: newPos[k] }, `${n.player} added to Most Wanted.`)}>
                Add
              </Button>
            </div>
            {notNow(n)}
          </>
        );
      }
      case "drive":
        return (
          <div className="grid grid-cols-2 gap-2">
            {notNow(n, "No drive")}
            <Button className="min-h-[44px] bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={!!busy}
              onClick={() => n.trip && setTrip({ nudge: n, prefill: n.trip })} data-testid="nudge-drive">
              <Car className="mr-2 h-4 w-4" /> Log the drive
            </Button>
          </div>
        );
      case "plan_show":
        return (
          <div className="grid grid-cols-2 gap-2">
            {notNow(n, "Later")}
            <Button className="min-h-[44px] bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={!!busy}
              onClick={async () => {
                const id = n.show_id;
                await act(n, "done");
                setItems([]);
                if (id) navigate(`/show-planner/${id}`);
              }}
              data-testid="nudge-plan">
              <CalendarCheck className="mr-2 h-4 w-4" /> Plan it
            </Button>
          </div>
        );
      default:
        return notNow(n);
    }
  };

  const open = items.length > 0 && !trip;
  const value = useMemo(() => ask, [ask]);

  return (
    <NudgeContext.Provider value={value}>
      {children}
      <Drawer open={open} onOpenChange={(o) => { if (!o && !tripOpen.current) closeAll(); }} shouldScaleBackground={false}>
        <DrawerContent className="max-h-[85vh]" data-testid="nudge-sheet">
          <DrawerHeader className="sr-only">
            <DrawerTitle>Quick question</DrawerTitle>
            <DrawerDescription>One tap, or skip it.</DrawerDescription>
          </DrawerHeader>
          <div className="space-y-3 overflow-y-auto px-4 pb-6 pt-2">
            {items.map((n) => {
              const Icon = ICONS[n.nudge] ?? Star;
              return (
                <section key={keyOf(n)} className="night-game-card min-w-0 space-y-3 overflow-hidden p-4" data-testid={`nudge-${n.nudge}-card`}>
                  <div className="flex items-start gap-3">
                    <Icon className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden />
                    <div className="min-w-0">
                      <h2 className="text-base font-bold leading-snug text-foreground">{n.title}</h2>
                      {n.body && <p className="mt-1 text-sm text-muted-foreground">{n.body}</p>}
                    </div>
                  </div>
                  {body(n)}
                </section>
              );
            })}
          </div>
        </DrawerContent>
      </Drawer>
      <TripDialog
        open={!!trip}
        onOpenChange={(o) => { if (!o) setTrip(null); }}
        prefill={trip?.prefill ?? null}
        onSaved={() => {
          const n = trip?.nudge;
          setTrip(null);
          if (n) void act(n, "done");
        }}
      />
    </NudgeContext.Provider>
  );
}
