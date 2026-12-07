// Show Planner (0042): one show's plan. Colton answers a few questions, the show-plan function researches the show
// and writes the plan, he ticks and edits it, and approving puts the timeline in To Do.
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { ArrowLeft, Check, Copy, ExternalLink, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { useInvalidateTodo } from "@/hooks/useTodo";
import { PageContainer } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  BRINGING_OPTIONS,
  dueDate,
  fmtDay,
  groupChecklist,
  PLAN_ERRORS,
  showDates,
  type ShowPlanAnswers,
  type ShowPlanContent,
  type ShowPlanRow,
  type TableShow,
  whenLabel,
} from "@/lib/showPlanner";

export default function ShowPlan() {
  const { showId } = useParams<{ showId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const invalidateTodo = useInvalidateTodo();
  const { isViewingAsMentor } = useMentorAccess();
  const readOnly = isViewingAsMentor;

  const { data, isLoading, error } = useQuery({
    queryKey: ["showPlan", showId],
    enabled: !!showId,
    queryFn: async () => {
      const { data: show, error: e1 } = await supabase
        .from("website_shows")
        .select("id, user_id, name, location, start_date, end_date, start_time, link, kind")
        .eq("id", showId!)
        .maybeSingle();
      if (e1) throw e1;
      const { data: plan, error: e2 } = await supabase
        .from("show_plans")
        .select("id, website_show_id, user_id, status, answers, plan, sources, generated_at, approved_at")
        .eq("website_show_id", showId!)
        .maybeSingle();
      if (e2) throw e2;
      return { show: show as TableShow | null, plan: plan as unknown as ShowPlanRow | null };
    },
  });

  const [editingAnswers, setEditingAnswers] = useState(false);
  const [building, setBuilding] = useState(false);
  const [draft, setDraft] = useState<ShowPlanContent | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(data?.plan?.plan ?? null);
    setDirty(false);
  }, [data?.plan?.plan, data?.plan?.generated_at]);

  if (isLoading) {
    return (
      <PageContainer maxWidth="2xl">
        <Skeleton className="h-64 w-full bg-muted/20" />
      </PageContainer>
    );
  }
  if (error || !data?.show) {
    return (
      <PageContainer maxWidth="2xl">
        <p className="text-muted-foreground">{error ? (error as Error).message : "Show not found."}</p>
        <Button variant="outline" className="mt-4 min-h-[44px]" onClick={() => navigate("/show-planner")}>Back to Show Planner</Button>
      </PageContainer>
    );
  }

  const { show, plan } = data;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["showPlan", showId] }).then(() =>
    queryClient.invalidateQueries({ queryKey: ["showPlanner"] }));

  const buildPlan = async (answers: ShowPlanAnswers) => {
    setBuilding(true);
    try {
      const { error: e1 } = await supabase.rpc("set_show_plan_answers", { p_show: show.id, p_answers: answers as never });
      if (e1) throw new Error(e1.message);
      const { error: e2 } = await supabase.functions.invoke("show-plan", { body: { show_id: show.id } });
      if (e2) {
        let code = "";
        if (e2 instanceof FunctionsHttpError) {
          try { code = (await e2.context.json())?.error ?? ""; } catch { /* not json */ }
        }
        throw new Error(PLAN_ERRORS[code] ?? "The plan could not be built just now. Try again in a few minutes.");
      }
      setEditingAnswers(false);
      await refresh();
      toast({ title: "Your plan is ready", description: "Look it over, tick and edit anything, then approve it." });
    } catch (e) {
      toast({ title: "No plan yet", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBuilding(false);
    }
  };

  const savePlan = async (next: ShowPlanContent, quiet = false) => {
    if (!plan) return false;
    const { error: e } = await supabase.from("show_plans").update({ plan: next as never }).eq("id", plan.id);
    if (e) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" });
      return false;
    }
    if (!quiet) toast({ title: "Saved" });
    setDirty(false);
    return true;
  };

  const approve = async () => {
    if (!plan || !draft) return;
    setBusy(true);
    const { data: n, error: e } = await supabase.rpc("approve_show_plan", { p_plan: plan.id, p_content: draft as never });
    setBusy(false);
    if (e) {
      toast({ title: "Could not approve the plan", description: e.message, variant: "destructive" });
      return;
    }
    invalidateTodo();
    await refresh();
    toast({ title: "Plan approved", description: `${n} reminders are in your To Do list.` });
  };

  const showQuestions = !readOnly && (editingAnswers || !plan?.plan);

  return (
    <PageContainer maxWidth="2xl">
      <Button variant="ghost" className="mb-2 min-h-[44px] px-0" onClick={() => navigate("/show-planner")}>
        <ArrowLeft className="mr-1 h-4 w-4" /> Show Planner
      </Button>
      <div className="mb-6">
        <h1 className="page-title mb-1">{show.name}</h1>
        <p className="text-muted-foreground">{[showDates(show), show.start_time, show.location].filter(Boolean).join(" · ")}</p>
        {show.link && (
          <a href={show.link} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-1 text-sm text-accent">
            Show listing <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </div>

      {show.kind !== "table" ? (
        <div className="night-game-card p-4 text-muted-foreground">Show Planner is for shows where you have a table. Mark this show TABLE in Website → Shows first.</div>
      ) : building ? (
        <div className="night-game-card p-6 text-center" data-testid="plan-building">
          <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-accent" />
          <p className="font-semibold text-foreground">Researching the show and writing your plan…</p>
          <p className="mt-1 text-sm text-muted-foreground">This takes about a minute. Keep this screen open.</p>
        </div>
      ) : showQuestions ? (
        <Questions
          initial={plan?.answers ?? {}}
          hasPlan={!!plan?.plan}
          onCancel={plan?.plan ? () => setEditingAnswers(false) : undefined}
          onSubmit={buildPlan}
        />
      ) : !plan?.plan || !draft ? (
        <div className="night-game-card p-4 text-muted-foreground">No plan yet. Colton builds it from his phone.</div>
      ) : (
        <PlanView
          show={show}
          plan={plan}
          draft={draft}
          readOnly={readOnly}
          dirty={dirty}
          busy={busy}
          onChange={(next, saveNow) => {
            setDraft(next);
            if (saveNow) savePlan(next, true);
            else setDirty(true);
          }}
          onSave={() => draft && savePlan(draft)}
          onApprove={approve}
          onRebuild={() => setEditingAnswers(true)}
        />
      )}
    </PageContainer>
  );
}

// ---------------------------------------------------------------- questions
function YesNo({ value, onChange, label }: { value: string | undefined; onChange: (v: "yes" | "no") => void; label: string }) {
  return (
    <div>
      <Label className="mb-2 block text-foreground">{label}</Label>
      <div className="flex gap-2" role="radiogroup" aria-label={label}>
        {(["yes", "no"] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={`min-h-[44px] flex-1 rounded-md border px-4 text-sm font-semibold ${
              value === v ? "border-accent bg-accent/10 text-foreground" : "border-border text-muted-foreground"
            }`}
          >
            {v === "yes" ? "Yes" : "No"}
          </button>
        ))}
      </div>
    </div>
  );
}

function Questions({ initial, hasPlan, onCancel, onSubmit }: {
  initial: ShowPlanAnswers; hasPlan: boolean; onCancel?: () => void; onSubmit: (a: ShowPlanAnswers) => void;
}) {
  const [a, setA] = useState<ShowPlanAnswers>({ bringing: ["Showcase cards", "Bargain Bin"], ...initial });
  const toggle = (opt: string) => {
    const cur = a.bringing ?? [];
    setA({ ...a, bringing: cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt] });
  };
  return (
    <div className="night-game-card space-y-5 p-4 md:p-6" data-testid="plan-questions">
      <div>
        <h2 className="text-lg font-bold text-foreground">{hasPlan ? "Change your answers" : "A few quick questions"}</h2>
        <p className="text-sm text-muted-foreground">Skip anything you don't know yet. The plan will tell you what to ask the promoter.</p>
      </div>
      <div>
        <Label htmlFor="table-number" className="mb-2 block text-foreground">Table number</Label>
        <Input id="table-number" value={a.table_number ?? ""} maxLength={20} onChange={(e) => setA({ ...a, table_number: e.target.value })}
          placeholder="e.g. 12 (leave blank if you don't know)" className="min-h-[44px]" />
      </div>
      <YesNo label="Is the table paid for?" value={a.table_paid} onChange={(v) => setA({ ...a, table_paid: v })} />
      <YesNo label="Anyone helping you at the table?" value={a.helper} onChange={(v) => setA({ ...a, helper: v })} />
      <div>
        <Label className="mb-2 block text-foreground">What are you bringing?</Label>
        <div className="flex flex-wrap gap-2">
          {BRINGING_OPTIONS.map((opt) => {
            const on = (a.bringing ?? []).includes(opt);
            return (
              <button key={opt} type="button" aria-pressed={on} onClick={() => toggle(opt)}
                className={`min-h-[44px] rounded-md border px-3 text-sm ${on ? "border-accent bg-accent/10 text-foreground" : "border-border text-muted-foreground"}`}>
                {on && <Check className="mr-1 inline h-4 w-4" />}{opt}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <Label htmlFor="prize" className="mb-2 block text-foreground">Giveaway prize for new followers</Label>
        <Input id="prize" value={a.prize ?? ""} maxLength={100} onChange={(e) => setA({ ...a, prize: e.target.value })}
          placeholder="e.g. a Cooper Flagg rookie" className="min-h-[44px]" />
      </div>
      <div>
        <Label htmlFor="notes" className="mb-2 block text-foreground">Anything else about this show?</Label>
        <Textarea id="notes" value={a.notes ?? ""} maxLength={500} onChange={(e) => setA({ ...a, notes: e.target.value })}
          placeholder="e.g. outdoor, big Pokémon crowd, setup at 7am" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-[44px] bg-primary font-semibold text-primary-foreground hover:bg-primary/90" onClick={() => onSubmit(a)} data-testid="build-plan">
          <Sparkles className="mr-1 h-4 w-4" /> {hasPlan ? "Rebuild my plan" : "Build my plan"}
        </Button>
        {onCancel && <Button variant="outline" className="min-h-[44px]" onClick={onCancel}>Cancel</Button>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- plan
function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      className="min-h-[44px]"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast({ title: "Could not copy", description: "Press and hold the text to copy it instead.", variant: "destructive" });
        }
      }}
    >
      {done ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />} {done ? "Copied" : label}
    </Button>
  );
}

function PlanView({ show, plan, draft, readOnly, dirty, busy, onChange, onSave, onApprove, onRebuild }: {
  show: TableShow; plan: ShowPlanRow; draft: ShowPlanContent; readOnly: boolean; dirty: boolean; busy: boolean;
  onChange: (next: ShowPlanContent, saveNow?: boolean) => void; onSave: () => void; onApprove: () => void; onRebuild: () => void;
}) {
  const approved = plan.status === "approved";
  const done = draft.checklist.filter((c) => c.done).length;
  const setPost = (i: number, field: "facebook" | "instagram", value: string) =>
    onChange({ ...draft, timeline: draft.timeline.map((t, j) => (j === i ? { ...t, [field]: value } : t)) });

  return (
    <div className="space-y-4" data-testid="plan-view">
      <div className="night-game-card p-4 md:p-6">
        <div className="mb-2 flex items-center gap-2">
          <Badge variant={approved ? "default" : "outline"}>{approved ? "APPROVED" : "DRAFT"}</Badge>
          {plan.generated_at && (
            <span className="text-xs text-muted-foreground">Built {new Date(plan.generated_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
          )}
        </div>
        <p className="text-foreground">{draft.summary}</p>
        {!approved && !readOnly && (
          <p className="mt-2 text-sm text-muted-foreground">Look it over, edit any post, then approve to put the reminders in To Do.</p>
        )}
      </div>

      {(draft.facts.length > 0 || draft.ask_promoter.length > 0) && (
        <div className="night-game-card p-4 md:p-6">
          <h2 className="mb-2 text-lg font-bold text-foreground">What we found</h2>
          {draft.facts.length === 0 && <p className="text-sm text-muted-foreground">The search found nothing reliable about this show online.</p>}
          <ul>
            {draft.facts.map((f, i) => (
              <li key={i} className="border-b border-border py-2 text-sm last:border-0">
                <span className="font-semibold text-foreground">{f.label}: </span>
                <span className="text-foreground">{f.value}</span>
                {!f.sure && <Badge variant="outline" className="ml-2 text-xs">CHECK THIS</Badge>}
                {f.source_url && (
                  <a href={f.source_url} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-1 text-xs text-accent">
                    Source <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </li>
            ))}
          </ul>
          {draft.ask_promoter.length > 0 && (
            <>
              <h3 className="mt-4 text-sm font-bold uppercase tracking-wide text-accent">Ask the promoter</h3>
              <ul className="mt-1 list-disc pl-5 text-sm text-foreground">
                {draft.ask_promoter.map((q, i) => <li key={i} className="py-1">{q}</li>)}
              </ul>
            </>
          )}
        </div>
      )}

      <div className="night-game-card p-4 md:p-6" data-testid="plan-checklist">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-bold text-foreground">Checklist</h2>
          <span className="text-sm text-muted-foreground">{done} of {draft.checklist.length}</span>
        </div>
        {groupChecklist(draft.checklist).map((g) => (
          <div key={g.group} className="mb-3">
            <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-accent">{g.group}</h3>
            {g.rows.map(({ item, index }) => (
              <label key={index} className="flex min-h-[44px] cursor-pointer items-center gap-3 border-b border-border text-sm text-foreground last:border-0">
                <Checkbox
                  checked={!!item.done}
                  disabled={readOnly}
                  onCheckedChange={(v) =>
                    onChange({ ...draft, checklist: draft.checklist.map((c, j) => (j === index ? { ...c, done: v === true } : c)) }, true)
                  }
                  className="h-5 w-5"
                />
                <span className={item.done ? "text-muted-foreground line-through" : ""}>{item.text}</span>
              </label>
            ))}
          </div>
        ))}
      </div>

      <div className="night-game-card p-4 md:p-6">
        <h2 className="mb-2 text-lg font-bold text-foreground">Follow-us giveaway</h2>
        <p className="text-sm text-foreground">{draft.giveaway.idea}</p>
        {draft.giveaway.sign_text && (
          <div className="mt-3 rounded-md border border-accent p-3 text-center font-semibold text-foreground">{draft.giveaway.sign_text}</div>
        )}
        {draft.giveaway.sign_text && <div className="mt-2"><CopyButton text={draft.giveaway.sign_text} label="Copy sign text" /></div>}
      </div>

      {draft.popular_buys.length > 0 && (
        <div className="night-game-card p-4 md:p-6">
          <h2 className="mb-2 text-lg font-bold text-foreground">Popular buys right now</h2>
          <ul className="list-disc pl-5 text-sm text-foreground">
            {draft.popular_buys.map((p, i) => <li key={i} className="py-1">{p}</li>)}
          </ul>
        </div>
      )}

      <div className="night-game-card p-4 md:p-6" data-testid="plan-timeline">
        <h2 className="mb-1 text-lg font-bold text-foreground">Timeline and posts</h2>
        <p className="mb-3 text-xs text-muted-foreground">Each step becomes a To Do reminder when you approve. Edit any post before you copy it.</p>
        <ol className="space-y-4">
          {draft.timeline.map((t, i) => (
            <li key={i} className="border-b border-border pb-4 last:border-0">
              <div className="text-xs font-bold uppercase tracking-wide text-accent">
                {whenLabel(t.days_before)} · {fmtDay(dueDate(show, t.days_before))}
              </div>
              <div className="font-semibold text-foreground">{t.title}</div>
              {t.notes && <p className="text-sm text-muted-foreground">{t.notes}</p>}
              {(["facebook", "instagram"] as const).map((field) =>
                t[field] ? (
                  <div key={field} className="mt-3">
                    <Label className="mb-1 block text-xs text-muted-foreground">{field === "facebook" ? "Facebook post" : "Instagram caption"}</Label>
                    <Textarea
                      value={t[field]}
                      readOnly={readOnly}
                      rows={7}
                      onChange={(e) => setPost(i, field, e.target.value)}
                      className="text-sm"
                    />
                    <div className="mt-2"><CopyButton text={t[field]} label={field === "facebook" ? "Copy for Facebook" : "Copy for Instagram"} /></div>
                  </div>
                ) : null,
              )}
            </li>
          ))}
        </ol>
      </div>

      {plan.sources.length > 0 && (
        <details className="night-game-card p-4 md:p-6">
          <summary className="min-h-[44px] cursor-pointer py-2 text-sm text-muted-foreground">Pages the search looked at ({plan.sources.length})</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {plan.sources.map((src) => (
              <li key={src.url}>
                <a href={src.url} target="_blank" rel="noreferrer" className="break-all text-accent">{src.title || src.url}</a>
              </li>
            ))}
          </ul>
        </details>
      )}

      {!readOnly && (
        <div className="sticky bottom-20 z-10 flex flex-wrap gap-2 rounded-md border border-border bg-card p-3 md:bottom-4">
          <Button className="min-h-[44px] flex-1 bg-primary font-semibold text-primary-foreground hover:bg-primary/90" disabled={busy} onClick={onApprove} data-testid="approve-plan">
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />}
            {approved ? (dirty ? "Save and update To Do" : "Update To Do") : "Approve plan"}
          </Button>
          {dirty && <Button variant="outline" className="min-h-[44px]" onClick={onSave}>Save edits</Button>}
          <Button variant="outline" className="min-h-[44px]" onClick={onRebuild}>
            <RefreshCw className="mr-1 h-4 w-4" /> Rebuild
          </Button>
        </div>
      )}
    </div>
  );
}
