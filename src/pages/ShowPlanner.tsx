// Show Planner (0042): Colton's upcoming TABLE shows with their plan status, and his master checklist.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, ChevronRight, Plus, RotateCcw, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { PageContainer } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { type ChecklistItem, groupChecklist, showDates, type TableShow, todayET } from "@/lib/showPlanner";

type PlanStatus = { website_show_id: string; status: string };

export default function ShowPlanner() {
  const navigate = useNavigate();
  const { isViewingAsMentor, viewingUserId, getEffectiveUserId } = useMentorAccess();

  const { data, isLoading, error } = useQuery({
    queryKey: ["showPlanner", viewingUserId],
    queryFn: async () => {
      const userId = await getEffectiveUserId();
      const today = todayET();
      const { data: shows, error: e1 } = await supabase
        .from("website_shows")
        .select("id, user_id, name, location, start_date, end_date, start_time, link, kind")
        .eq("user_id", userId)
        .eq("kind", "table")
        .eq("approved", true)
        .order("start_date");
      if (e1) throw e1;
      const upcoming = ((shows || []) as TableShow[]).filter((s) => (s.end_date ?? s.start_date) >= today);
      const ids = upcoming.map((s) => s.id);
      let plans: PlanStatus[] = [];
      if (ids.length) {
        const { data: p, error: e2 } = await supabase.from("show_plans").select("website_show_id, status").in("website_show_id", ids);
        if (e2) throw e2;
        plans = (p || []) as PlanStatus[];
      }
      return { userId, shows: upcoming, plans };
    },
  });

  const statusOf = (id: string) => data?.plans.find((p) => p.website_show_id === id)?.status;

  return (
    <PageContainer maxWidth="2xl">
      <div className="mb-6">
        <h1 className="page-title mb-2">SHOW PLANNER</h1>
        <p className="text-muted-foreground">
          {isViewingAsMentor
            ? "Colton's show plans. You can read them; only he builds and approves them."
            : "Pick a show where you have a table. Show Planner looks the show up, builds your checklist and posts, and puts reminders in To Do."}
        </p>
      </div>

      <div className="night-game-card mb-6 p-4 md:p-6">
        <h2 className="mb-1 text-lg font-bold text-foreground">Your table shows</h2>
        <p className="mb-3 text-xs text-muted-foreground">Shows marked TABLE in Website → Shows.</p>
        {error && <p className="metric-negative text-sm">Could not load shows: {(error as Error).message}</p>}
        {isLoading ? (
          <Skeleton className="h-24 w-full bg-muted/20" />
        ) : !data || data.shows.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            No upcoming table shows yet. Add one in Website → Shows and pick TABLE.
            <div className="mt-3">
              <Button variant="outline" className="min-h-[44px]" onClick={() => navigate("/website")}>Go to Website → Shows</Button>
            </div>
          </div>
        ) : (
          <ul>
            {data.shows.map((s) => {
              const st = statusOf(s.id);
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => navigate(`/show-planner/${s.id}`)}
                    className="flex min-h-[64px] w-full items-center gap-3 border-b border-border py-3 text-left last:border-0"
                    data-testid="planner-show"
                  >
                    <CalendarCheck className="h-5 w-5 shrink-0 text-accent" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold leading-snug text-foreground">{s.name}</div>
                      <div className="text-xs text-muted-foreground">{[showDates(s), s.location].filter(Boolean).join(" · ")}</div>
                    </div>
                    <Badge variant={st === "approved" ? "default" : "outline"} className="shrink-0 text-xs">
                      {st === "approved" ? "PLAN READY" : st === "draft" ? "DRAFT" : "NO PLAN"}
                    </Badge>
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {data && <MasterChecklist userId={data.userId} readOnly={isViewingAsMentor} />}
    </PageContainer>
  );
}

// ---------------------------------------------------------------- master checklist
function MasterChecklist({ userId, readOnly }: { userId: string; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [group, setGroup] = useState("Always bring");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["showChecklist", userId],
    queryFn: async () => {
      const { data: d, error } = await supabase.rpc("get_show_checklist", { p_user_id: userId });
      if (error) throw error;
      return d as unknown as { items: ChecklistItem[]; is_default: boolean };
    },
  });
  const items = data?.items ?? [];
  const groups = Array.from(new Set(items.map((i) => i.group)));
  if (groups.length === 0) groups.push("Always bring");

  const save = async (next: ChecklistItem[] | null) => {
    setSaving(true);
    const { error } = next === null
      ? await supabase.from("show_checklists").delete().eq("user_id", userId)
      : await supabase.from("show_checklists").upsert({ user_id: userId, items: next.map(({ group: g, text: t }) => ({ group: g, text: t })) });
    setSaving(false);
    if (error) {
      toast({ title: "Could not save the checklist", description: error.message, variant: "destructive" });
      return false;
    }
    queryClient.invalidateQueries({ queryKey: ["showChecklist"] });
    return true;
  };

  const add = async () => {
    const t = text.trim();
    if (!t) return;
    if (await save([...items, { group, text: t.slice(0, 120) }])) setText("");
  };

  return (
    <div className="night-game-card p-4 md:p-6" data-testid="master-checklist">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-foreground">Master checklist</h2>
        {!readOnly && data && !data.is_default && (
          <Button variant="ghost" size="sm" className="min-h-[44px]" disabled={saving} onClick={() => save(null)}>
            <RotateCcw className="mr-1 h-4 w-4" /> Reset
          </Button>
        )}
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        Every show plan starts from this list. The plan adds anything a particular show needs, like a canopy for an outdoor show.
      </p>
      {isLoading ? (
        <Skeleton className="h-40 w-full bg-muted/20" />
      ) : (
        groupChecklist(items).map((g) => (
          <div key={g.group} className="mb-3">
            <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-accent">{g.group}</h3>
            <ul>
              {g.rows.map(({ item, index }) => (
                <li key={index} className="flex min-h-[44px] items-center gap-2 border-b border-border text-sm text-foreground last:border-0">
                  <span className="flex-1">{item.text}</span>
                  {!readOnly && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-10 shrink-0"
                      disabled={saving}
                      onClick={() => save(items.filter((_, i) => i !== index))}
                      aria-label={`Remove ${item.text}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      {!readOnly && (
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <Select value={group} onValueChange={setGroup}>
            <SelectTrigger className="min-h-[44px] sm:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              {groups.map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input
            value={text}
            maxLength={120}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
            placeholder="Add an item"
            className="min-h-[44px] flex-1"
          />
          <Button className="min-h-[44px]" disabled={saving || !text.trim()} onClick={add}>
            <Plus className="mr-1 h-4 w-4" /> Add
          </Button>
        </div>
      )}
    </div>
  );
}
