import { useState, useEffect, useRef, useMemo } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/fetchAll";
import { useToast } from "@/hooks/use-toast";
import { useAskNudges } from "@/components/nudges/NudgeProvider";
import { compressPhoto, validatePhotoFile } from "@/lib/photoCompression";
import { uploadCardPhoto } from "@/lib/photoUpload";
import { Loader2, Info, Upload, X, Camera, ScanLine, Check, AlertTriangle, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { prepareForReading, readCard, type CardReadFields } from "@/lib/cardReader";
import { checkCard, type CardFix, type CardIssue } from "@/lib/cardCheck";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CameraCapture } from "@/components/forms/CameraCapture";
import { CurrencyInput } from "@/components/forms/CurrencyInput";
import { PriceLookupButtons } from "@/components/showCards/PriceLookup";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { format } from "date-fns";
import { formatBusinessDate } from "@/lib/dateUtils";
import { PageContainer } from "@/components/layout/AppLayout";
import { formatMoney, normalizeMoneyInput, parseAmount } from "@/lib/numericUtils";
import { Badge } from "@/components/ui/badge";
import { useWebsiteSettings } from "@/hooks/useWebsiteSettings";
import { effectiveOfferFloor, isFuture, pctToPercentText, validateOfferFloor } from "@/lib/webShop";

// Raw-card conditions Colton picks by hand. A graded card's condition is its grade, e.g. "PSA 10".
const RAW_CONDITIONS = ["Mint", "Near Mint", "Excellent", "Good", "Fair", "Poor"];
const GRADERS = ["PSA", "BGS", "SGC", "CGC", "TAG"];
const GRADED_CHOICE = "__graded";
/** "PSA 10" -> ["PSA", "10"]; anything not starting with a grading company -> null. */
function splitGrade(condition: string): [string, string] | null {
  const m = condition.trim().match(/^([A-Za-z]{2,4})\s+(.+)$/);
  if (!m || RAW_CONDITIONS.includes(condition)) return null;
  return [m[1].toUpperCase(), m[2]];
}

// Fields the card reader can fill. Lot, cost basis and asking price are never filled for you.
type ReadKey =
  | "playerName" | "year" | "brand" | "set" | "cardNumber" | "parallel" | "serialNumber"
  | "condition" | "certNumber" | "rookie" | "autograph" | "sport" | "team";
type ReadMark = { kind: "read" | "check"; note: string | null };
type ReadState = "idle" | "reading" | "done" | "graded" | "not_card" | "limit" | "error";

export default function CreateShowCard() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const askNudges = useAskNudges();
  const { id } = useParams();
  const isEditMode = !!id;
  const [searchParams] = useSearchParams();
  const startInBin = !isEditMode && searchParams.get("bin") === "1";

  const [selectedLotId, setSelectedLotId] = useState("");
  const [playerName, setPlayerName] = useState("");
  const [year, setYear] = useState("");
  const [brand, setBrand] = useState("");
  const [set, setSet] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [condition, setCondition] = useState("");
  const [gradedMode, setGradedMode] = useState(false);
  const [gradeCompany, setGradeCompany] = useState("PSA");
  const [gradeValue, setGradeValue] = useState("");
  // Keep the graded fields in step when a condition arrives from the database or the card reader.
  useEffect(() => {
    const g = splitGrade(condition);
    if (g) { setGradedMode(true); setGradeCompany(g[0]); setGradeValue(g[1]); }
    else if (RAW_CONDITIONS.includes(condition)) setGradedMode(false);
  }, [condition]);
  const [parallel, setParallel] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  const [certNumber, setCertNumber] = useState("");
  const [rookie, setRookie] = useState(false);
  const [autograph, setAutograph] = useState(false);
  const [costBasis, setCostBasis] = useState("");
  const [askingPrice, setAskingPrice] = useState("");
  // Website (cssportscards.com "Shop the Case")
  const [showOnWebsite, setShowOnWebsite] = useState(startInBin);
  // Bargain Bin: a value card ($2–$20) kept apart from the case. On the website it shows only in
  // The Bargain Bin, never in Shop the Case, and never takes offers.
  const [inBin, setInBin] = useState(startInBin);
  const homeRoute = inBin ? "/bargain-bin" : "/show-cards";
  const [offerFloor, setOfferFloor] = useState(""); // blank = website default %
  const [sport, setSport] = useState("");
  const [team, setTeam] = useState("");
  // Homefield Advantage (0033): "auto" = EndZone's suggestion from team + year; else a stadium, "pa_born" or "none".
  const [homefield, setHomefield] = useState("auto");
  const [frontPhoto, setFrontPhoto] = useState<File | null>(null);
  const [backPhoto, setBackPhoto] = useState<File | null>(null);
  const [frontPreview, setFrontPreview] = useState<string | null>(null);
  const [backPreview, setBackPreview] = useState<string | null>(null);
  const [existingFrontUrl, setExistingFrontUrl] = useState<string | null>(null);
  const [existingBackUrl, setExistingBackUrl] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [showFrontCamera, setShowFrontCamera] = useState(false);
  const [showBackCamera, setShowBackCamera] = useState(false);
  const frontFileInputRef = useRef<HTMLInputElement>(null);
  const backFileInputRef = useRef<HTMLInputElement>(null);

  // Card reader state
  const [readState, setReadState] = useState<ReadState>("idle");
  const [marks, setMarks] = useState<Partial<Record<ReadKey, ReadMark>>>({});
  const userEdited = useRef<Set<ReadKey>>(new Set()); // typed by hand: the reader never overwrites these
  const readFilled = useRef<Set<ReadKey>>(new Set()); // filled by the reader: a new read may replace these
  const readSeq = useRef(0);
  // Card check: what the reader last saw on these photos (null = not read since the photos were set)
  const [readFields, setReadFields] = useState<CardReadFields | null>(null);
  const [checkingSave, setCheckingSave] = useState(false);
  const [saveIssues, setSaveIssues] = useState<CardIssue[] | null>(null);
  const skipCheck = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  const [errors, setErrors] = useState({
    lot: "",
    playerName: "",
    year: "",
    askingPrice: "",
  });

  const currentYear = new Date().getFullYear();

  // Load existing show card data in edit mode
  const { data: existingCard, isLoading: loadingCard } = useQuery({
    queryKey: ["show_card", id],
    queryFn: async () => {
      if (!id) return null;
      const { data, error } = await supabase
        .from("show_cards")
        .select("*, lots!lot_id(source)")
        .eq("id", id)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!id,
  });

  // Pre-populate form fields when existing card loads
  useEffect(() => {
    if (existingCard) {
      setSelectedLotId(existingCard.lot_id);
      setPlayerName(existingCard.player_name);
      setYear(existingCard.year || "");
      
      // Extract card_details JSONB
      const details = existingCard.card_details as any;
      setBrand(details?.brand || "");
      setSet(details?.set || "");
      setCardNumber(details?.card_number || "");
      setCondition(details?.condition || "");
      setParallel(details?.parallel || "");
      setSerialNumber(details?.serial_number || "");
      setCertNumber(details?.cert_number || "");
      setRookie(details?.rookie === true);
      setAutograph(details?.autograph === true);
      
      setCostBasis(existingCard.cost_basis ? existingCard.cost_basis.toString() : "");
      setAskingPrice(existingCard.asking_price ? existingCard.asking_price.toString() : "");
      setShowOnWebsite(!!existingCard.show_on_website);
      setInBin(!!existingCard.in_bargain_bin);
      setOfferFloor(existingCard.offer_floor != null ? Number(existingCard.offer_floor).toFixed(2) : "");
      setSport(existingCard.sport || "");
      setTeam(existingCard.team || "");
      setHomefield(existingCard.homefield ?? "auto");
      
      // Set existing photo URLs (not File objects)
      if (existingCard.photo_front_url) {
        setFrontPreview(existingCard.photo_front_url);
        setExistingFrontUrl(existingCard.photo_front_url);
      }
      if (existingCard.photo_back_url) {
        setBackPreview(existingCard.photo_back_url);
        setExistingBackUrl(existingCard.photo_back_url);
      }
    }
  }, [existingCard]);

  // Handle load errors
  useEffect(() => {
    if (isEditMode && !loadingCard && !existingCard) {
      toast({
        title: "Error loading show card",
        description: "Show card not found",
        variant: "destructive",
      });
      navigate(homeRoute);
    }
  }, [isEditMode, loadingCard, existingCard, toast, navigate]);

  // Fetch active lots
  const { data: lots, isLoading: loadingLots } = useQuery({
    queryKey: ["active-lots-for-cards"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("lots")
        .select("id, source, purchase_date, total_cost")
        .eq("status", "active")
        .order("purchase_date", { ascending: false });

      if (error) throw error;
      return data;
    },
  });

  // Teams already used on the user's cards, for the Team suggestions list
  const { data: knownTeams } = useQuery({
    queryKey: ["show-card-teams"],
    queryFn: async () => {
      const data = await fetchAllRows((from, to) =>
        supabase.from("show_cards").select("team").not("team", "is", null).order("id", { ascending: true }).range(from, to),
      );
      return Array.from(new Set(data.map((r) => r.team as string))).sort();
    },
  });

  // Why a card can't go on the website yet (null = it can). Mirrors the
  // show_cards_website_ready rule in the database.
  const websiteBlocker = (() => {
    const price = parseFloat(askingPrice);
    if (inBin && !(price >= 2)) return "Bargain Bin cards must be $2 or more to list on the website.";
    if (!inBin && !(price >= 10)) return "Asking price must be $10 or more to list on the website.";
    if (!frontPreview) return "Add a front photo to list on the website.";
    return null;
  })();
  const websiteOn = showOnWebsite && !websiteBlocker;
  // Marvel / Disney cards use the Team box for the character or film (shown on the site as "MARVEL · SPIDER-MAN").
  // Pokémon (0028): the Pokémon's name goes in the name box and the series (e.g. Scarlet & Violet) in the Team box.
  const isPokemon = sport === "pokemon";
  const isPopCulture = sport === "marvel" || sport === "disney" || isPokemon;

  // Website collections (0033). Turn Back the Clock = 1999 and earlier, from the year.
  const cardYear = Number((year.match(/(19|20)\d\d/) || [])[0]) || null;
  const isClock = cardYear != null && cardYear <= 1999;
  const homefieldSport = ["football", "baseball", "basketball", "hockey"].includes(sport);
  const [suggestKey, setSuggestKey] = useState({ team: "", sport: "", year: "" });
  useEffect(() => {
    const t = setTimeout(() => setSuggestKey({ team: team.trim(), sport, year: year.trim() }), 400);
    return () => clearTimeout(t);
  }, [team, sport, year]);
  const { data: stadiums } = useQuery({
    queryKey: ["web-stadiums"],
    queryFn: async () => {
      const { data, error } = await supabase.from("web_stadiums").select("slug, name, region, years_label")
        .eq("active", true).order("sort_order");
      if (error) throw error;
      return data || [];
    },
    staleTime: 60 * 60 * 1000,
  });
  const { data: suggested } = useQuery({
    queryKey: ["homefield-suggest", suggestKey],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("web_homefield_suggest",
        { p_team: suggestKey.team, p_sport: suggestKey.sport, p_year: suggestKey.year });
      if (error) throw error;
      return (data as string | null) || null;
    },
    enabled: homefieldSport && suggestKey.team !== "",
    staleTime: 5 * 60 * 1000,
  });
  const stadiumName = (slug: string | null | undefined) =>
    (stadiums || []).find((s) => s.slug === slug)?.name || null;
  const homefieldShows = homefieldSport && (homefield === "auto" ? !!suggested : homefield !== "none");

  // Make an Offer: the hidden floor at/above which website offers are accepted automatically.
  const { data: websiteSettings } = useWebsiteSettings();
  const offerFloorError = inBin ? null : validateOfferFloor(offerFloor, askingPrice); // bin cards take no offers
  const binPriceNote = inBin && parseFloat(askingPrice) > 20
    ? "The Bargain Bin is for $2–$20 cards. At this price it may belong in the case." : null;
  const floorPct = websiteSettings?.offer_floor_pct ?? 0.85;
  const defaultFloor = effectiveOfferFloor(normalizeMoneyInput(askingPrice), null, floorPct);
  const heldOnline = isFuture(existingCard?.held_until);

  // ---------------------------------------------------------------------------
  // Card reader: reads the details off the photos and fills the empty fields.
  // ---------------------------------------------------------------------------
  const textSetters: Record<Exclude<ReadKey, "rookie" | "autograph">, (v: string) => void> = {
    playerName: setPlayerName, year: setYear, brand: setBrand, set: setSet, cardNumber: setCardNumber,
    parallel: setParallel, serialNumber: setSerialNumber, condition: setCondition, certNumber: setCertNumber,
    sport: setSport, team: setTeam,
  };
  const current: Record<ReadKey, string | boolean> = {
    playerName, year, brand, set, cardNumber, parallel, serialNumber, condition, certNumber, sport, team, rookie, autograph,
  };
  const currentRef = useRef(current);
  currentRef.current = current;

  /** Call from a field's onChange: the user's own value wins over the reader from now on. */
  const markEdited = (key: ReadKey) => {
    userEdited.current.add(key);
    readFilled.current.delete(key);
    setMarks((m) => {
      if (!m[key]) return m;
      const next = { ...m };
      delete next[key];
      return next;
    });
  };

  const applyRead = (f: CardReadFields) => {
    const now = currentRef.current;
    const nextMarks: Partial<Record<ReadKey, ReadMark>> = {};
    const canFill = (k: ReadKey) => !userEdited.current.has(k) && (readFilled.current.has(k) || !now[k]);
    const put = (k: Exclude<ReadKey, "rookie" | "autograph">, value: string | null, sure: boolean, note: string | null) => {
      if (!canFill(k)) return;
      if (!value) {
        // Nothing readable. For the required fields, say why so it's clear what to type.
        if ((k === "playerName" || k === "year") && note) nextMarks[k] = { kind: "check", note };
        if (readFilled.current.has(k)) { textSetters[k](""); readFilled.current.delete(k); }
        return;
      }
      textSetters[k](value);
      readFilled.current.add(k);
      nextMarks[k] = sure ? { kind: "read", note: null } : { kind: "check", note };
    };
    const flag = (k: "rookie" | "autograph", field: CardReadFields["rookie"], set: (v: boolean) => void) => {
      if (!canFill(k) || !field.value) return;
      set(true);
      readFilled.current.add(k);
      nextMarks[k] = field.sure ? { kind: "read", note: null } : { kind: "check", note: field.note };
    };

    put("playerName", f.player_name.value, f.player_name.sure, f.player_name.note);
    put("year", f.year.value, f.year.sure, f.year.note);
    put("brand", f.brand.value, f.brand.sure, f.brand.note);
    put("set", f.set_name.value, f.set_name.sure, f.set_name.note);
    put("cardNumber", f.card_number.value, f.card_number.sure, f.card_number.note);
    put("parallel", f.parallel.value, f.parallel.sure, f.parallel.note);
    put("serialNumber", f.serial_number.value, f.serial_number.sure, f.serial_number.note);
    flag("rookie", f.rookie, setRookie);
    flag("autograph", f.autograph, setAutograph);
    const graded = f.graded.value && !!f.grade.value;
    if (graded) {
      const label = [f.grading_company.value, f.grade.value].filter(Boolean).join(" ");
      put("condition", label, f.grade.sure && f.grading_company.sure, f.grade.note ?? f.grading_company.note);
      put("certNumber", f.cert_number.value, f.cert_number.sure, f.cert_number.note);
    }
    put("sport", f.sport.value, f.sport.sure, f.sport.note);
    put("team", f.team.value, f.team.sure, f.team.note);

    setMarks(nextMarks);
    return graded;
  };

  const runRead = async () => {
    const frontSource = frontPhoto ?? frontPreview;
    if (!frontSource) return;
    const seq = ++readSeq.current;
    setReadState("reading");
    try {
      const backSource = backPhoto ?? backPreview;
      const [front, back] = await Promise.all([
        prepareForReading(frontSource),
        backSource ? prepareForReading(backSource) : Promise.resolve(null),
      ]);
      const result = await readCard(front, back);
      if (seq !== readSeq.current) return; // a newer read (or Clear) superseded this one
      if (result.status === "limit") return setReadState("limit");
      if (result.status === "error") return setReadState("error");
      if (!result.isSportsCard) return setReadState("not_card");
      setReadFields(result.fields);
      const graded = applyRead(result.fields);
      setReadState(graded ? "graded" : "done");
    } catch (e) {
      console.error("Card read failed:", e);
      if (seq === readSeq.current) setReadState("error");
    }
  };

  const clearRead = () => {
    readSeq.current++;
    setReadFields(null);
    for (const k of readFilled.current) {
      if (k === "rookie") setRookie(false);
      else if (k === "autograph") setAutograph(false);
      else textSetters[k]("");
    }
    readFilled.current.clear();
    setMarks({});
    setReadState("idle");
  };

  // Adding a new photo while adding a card reads it automatically, after a short pause so that
  // taking the front and then the back costs one read, not two. Editing a card reads only on request.
  useEffect(() => {
    if (isEditMode || !frontPhoto) return;
    const t = setTimeout(() => { void runRead(); }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frontPhoto, backPhoto, isEditMode]);

  const markOf = (k: ReadKey) => marks[k];
  const markInputClass = (k: ReadKey) =>
    marks[k]?.kind === "check" ? "border-amber-500 ring-1 ring-amber-400" : marks[k]?.kind === "read" ? "border-green-600" : "";
  const MarkBadge = ({ k }: { k: ReadKey }) => {
    const m = markOf(k);
    if (!m) return null;
    return m.kind === "read" ? (
      <span className="ml-2 inline-flex items-center gap-0.5 rounded bg-green-100 px-1.5 py-0.5 text-xs font-semibold text-green-800">
        <Check className="h-3 w-3" /> read
      </span>
    ) : (
      <span className="ml-2 inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900">
        <AlertTriangle className="h-3 w-3" /> check
      </span>
    );
  };
  const MarkNote = ({ k }: { k: ReadKey }) => {
    const m = markOf(k);
    return m?.kind === "check" && m.note ? <p className="mt-1 text-sm text-amber-300">{m.note}</p> : null;
  };

  const handleFrontPhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      validatePhotoFile(file);
      setFrontPhoto(file);
      setReadFields(null);
      const reader = new FileReader();
      reader.onloadend = () => {
        setFrontPreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    } catch (error: any) {
      toast({
        title: "Invalid photo",
        description: error.message,
        variant: "destructive",
      });
    }
  };

  const handleBackPhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      validatePhotoFile(file);
      setBackPhoto(file);
      setReadFields(null);
      const reader = new FileReader();
      reader.onloadend = () => {
        setBackPreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    } catch (error: any) {
      toast({
        title: "Invalid photo",
        description: error.message,
        variant: "destructive",
      });
    }
  };

  const removeFrontPhoto = () => {
    setReadFields(null);
    readSeq.current++;
    if (readState === "reading") setReadState("idle");
    setFrontPhoto(null);
    setFrontPreview(null);
    setExistingFrontUrl(null);
  };

  const removeBackPhoto = () => {
    setBackPhoto(null);
    setBackPreview(null);
    setExistingBackUrl(null);
  };

  const handleFrontCameraCapture = (capturedFile: File) => {
    setShowFrontCamera(false);
    // Reuse existing validation and preview logic
    const mockEvent = { target: { files: [capturedFile] } } as any;
    handleFrontPhotoSelect(mockEvent);
  };

  const handleBackCameraCapture = (capturedFile: File) => {
    setShowBackCamera(false);
    // Reuse existing validation and preview logic
    const mockEvent = { target: { files: [capturedFile] } } as any;
    handleBackPhotoSelect(mockEvent);
  };

  const validateForm = () => {
    const newErrors = {
      lot: "",
      playerName: "",
      year: "",
      askingPrice: "",
    };

    let isValid = true;

    if (!selectedLotId) {
      newErrors.lot = "Lot is required";
      isValid = false;
    }

    if (!playerName.trim()) {
      newErrors.playerName = isPokemon ? "Pokémon is required" : isPopCulture ? "Character is required" : "Player name is required";
      isValid = false;
    }

    if (!year || parseInt(year) < 1950 || parseInt(year) > currentYear + 1) {
      newErrors.year = `Year must be between 1950 and ${currentYear + 1}`;
      isValid = false;
    }

    if (!askingPrice || parseFloat(askingPrice) <= 0) {
      newErrors.askingPrice = "Asking price must be greater than 0";
      isValid = false;
    }

    if (offerFloorError) isValid = false;

    setErrors(newErrors);
    return isValid;
  };

  const isFormValid = () => {
    return (
      selectedLotId !== "" &&
      playerName.trim() !== "" &&
      year !== "" &&
      parseInt(year) >= 1950 &&
      parseInt(year) <= currentYear + 1 &&
      askingPrice !== "" &&
      parseFloat(askingPrice) > 0 &&
      !offerFloorError &&
      (!gradedMode || gradeValue !== "") &&
      (!websiteOn || (sport !== "" && team.trim() !== ""))
    );
  };

  // ---------------------------------------------------------------------------
  // Card check: live list of things that look wrong, and a last look on save.
  // ---------------------------------------------------------------------------
  const checkInput = {
    playerName, year, set, cardNumber, parallel, serialNumber, condition, certNumber,
    rookie, autograph, costBasis, askingPrice, inBin,
  };
  const issues = useMemo(() => checkCard(checkInput, readFields),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playerName, year, set, cardNumber, parallel, serialNumber, condition, certNumber, rookie, autograph, costBasis, askingPrice, inBin, readFields]);

  const applyFix = (fix: CardFix) => {
    switch (fix.field) {
      case "rookie": setRookie(fix.value); markEdited("rookie"); break;
      case "autograph": setAutograph(fix.value); markEdited("autograph"); break;
      case "condition": {
        const g = splitGrade(fix.value);
        if (g) { setGradedMode(true); setGradeCompany(g[0]); setGradeValue(g[1]); }
        setCondition(fix.value); markEdited("condition");
        break;
      }
      default: textSetters[fix.field](fix.value); markEdited(fix.field);
    }
    setSaveIssues((list) => list && list.filter((i) => !(i.fix && i.fix.field === fix.field)));
  };

  /** Read the photos for the save check without changing the form. Gives up after 20 seconds. */
  const readForCheck = async (): Promise<CardReadFields | null> => {
    const frontSource = frontPhoto ?? frontPreview;
    if (!frontSource) return null;
    try {
      const backSource = backPhoto ?? backPreview;
      const work = (async () => {
        const [front, back] = await Promise.all([
          prepareForReading(frontSource),
          backSource ? prepareForReading(backSource) : Promise.resolve(null),
        ]);
        return readCard(front, back);
      })();
      const result = await Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), 20000))]);
      if (result && result.status === "ok" && result.isSportsCard) {
        setReadFields(result.fields);
        return result.fields;
      }
    } catch (e) {
      console.error("Card check read failed:", e);
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) return;

    // Last look before saving: read the photos if they haven't been read, then stop on anything likely wrong.
    if (!skipCheck.current) {
      let fields = readFields;
      if (!fields && readState !== "limit" && readState !== "not_card" && (frontPhoto || frontPreview)) {
        setCheckingSave(true);
        fields = await readForCheck();
        setCheckingSave(false);
      }
      const mustLook = checkCard(checkInput, fields).filter((i) => i.level === "fix");
      if (mustLook.length) {
        setSaveIssues(mustLook);
        return;
      }
    }
    skipCheck.current = false;

    setIsSubmitting(true);

    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Not authenticated");

      let frontPhotoUrl = existingFrontUrl;
      let backPhotoUrl = existingBackUrl;

      // Helper function to delete old photo from storage
      const deletePhotoFromStorage = async (url: string) => {
        if (!url) return;
        try {
          const path = url.split('/show_cards/')[1];
          if (path) {
            await supabase.storage.from("show_cards").remove([path]);
          }
        } catch (error) {
          console.error("Error deleting old photo:", error);
        }
      };

      // Handle front photo
      if (frontPhoto) {
        // New photo selected - upload it
        setUploadProgress("Processing front photo...");
        const compressedFront = await compressPhoto(frontPhoto);
        setUploadProgress("Uploading front photo...");
        frontPhotoUrl = await uploadCardPhoto(user.id, "front", compressedFront);

        // Delete old photo if it exists
        if (isEditMode && existingFrontUrl) {
          await deletePhotoFromStorage(existingFrontUrl);
        }
      } else if (!frontPreview && isEditMode && existingFrontUrl) {
        // Photo was removed in edit mode
        await deletePhotoFromStorage(existingFrontUrl);
        frontPhotoUrl = null;
      }

      // Handle back photo
      if (backPhoto) {
        // New photo selected - upload it
        setUploadProgress("Processing back photo...");
        const compressedBack = await compressPhoto(backPhoto);
        setUploadProgress("Uploading back photo...");
        backPhotoUrl = await uploadCardPhoto(user.id, "back", compressedBack);

        // Delete old photo if it exists
        if (isEditMode && existingBackUrl) {
          await deletePhotoFromStorage(existingBackUrl);
        }
      } else if (!backPreview && isEditMode && existingBackUrl) {
        // Photo was removed in edit mode
        await deletePhotoFromStorage(existingBackUrl);
        backPhotoUrl = null;
      }

      setUploadProgress(isEditMode ? "Updating card..." : "Creating card...");

      // Build card_details JSONB
      const cardDetails = {
        brand: brand.trim() || null,
        set: set.trim() || null,
        card_number: cardNumber.trim() || null,
        condition: condition.trim() || null,
        parallel: parallel.trim() || null,
        serial_number: serialNumber.trim() || null,
        cert_number: certNumber.trim() || null,
        rookie: rookie || null,
        autograph: autograph || null,
      };

      const cardData = {
        player_name: playerName.trim(),
        year: year,
        card_details: cardDetails,
        cost_basis: parseAmount(costBasis),
        asking_price: parseAmount(askingPrice),
        photo_front_url: frontPhotoUrl,
        photo_back_url: backPhotoUrl,
        sport: sport || null,
        team: team.trim() || null,
        homefield: homefieldSport && homefield !== "auto" ? homefield : null,
        // Never send "on" for a card that isn't ready; the database rejects it anyway.
        show_on_website: websiteOn && !!frontPhotoUrl && sport !== "" && team.trim() !== "",
        offer_floor: !inBin && offerFloor.trim() ? Number(normalizeMoneyInput(offerFloor)) : null,
        in_bargain_bin: inBin,
      };

      let savedId: string | null = isEditMode ? id ?? null : null;
      if (isEditMode) {
        // Update existing show card
        const { error } = await supabase
          .from("show_cards")
          .update(cardData)
          .eq("id", id);

        if (error) throw error;

        toast({
          title: "Show card updated!",
          description: `${playerName} (${year}) has been updated successfully`,
        });
      } else {
        // Create new show card
        const { data: created, error } = await supabase.from("show_cards").insert({
          ...cardData,
          user_id: user.id,
          lot_id: selectedLotId,
          status: "available",
        }).select("id").single();

        if (error) throw error;
        savedId = created?.id ?? null;

        toast({
          title: "Show card added!",
          description: `${playerName} (${year}) added to inventory`,
        });
      }

      navigate(homeRoute);
      // 0045: Feature this card? / Make it the Weekly Headliner? — only when it applies, after the save.
      askNudges("card_saved", savedId);
    } catch (error: any) {
      console.error(`${isEditMode ? "Update" : "Create"} show card error:`, error);
      toast({
        title: `Error ${isEditMode ? "updating" : "creating"} show card`,
        description: error.message || "Please try again",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
      setUploadProgress("");
    }
  };

  const handleCancel = () => {
    navigate(homeRoute);
  };

  if (loadingLots || (isEditMode && loadingCard)) {
    return (
      <PageContainer maxWidth="2xl">
        <div className="flex items-center justify-center py-12">
          <div className="text-center">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground mx-auto mb-4" />
            <p className="text-muted-foreground">
              {isEditMode ? "Loading show card data..." : "Loading..."}
            </p>
          </div>
        </div>
      </PageContainer>
    );
  }

  if (!isEditMode && (!lots || lots.length === 0)) {
    return (
      <PageContainer maxWidth="2xl">
        <h1 className="text-h1 mb-2">ADD SHOW CARD</h1>
        <Alert className="mt-6 bg-yellow-50 dark:bg-yellow-950/20 border-l-4 border-yellow-500">
          <Info className="h-5 w-5 text-yellow-500" />
          <AlertDescription className="ml-2">
            No active lots found. You need to create a lot first before adding show
            cards.
          </AlertDescription>
        </Alert>
        <div className="mt-6">
          <Button
            onClick={() => navigate("/lots/new")}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            Create a Lot
          </Button>
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer maxWidth="2xl">
      <div className="mb-6">
        {/* Page Title - Uses page-title class for white text on dark background */}
        <h1 className="page-title mb-2">
          {isEditMode ? (inBin ? "EDIT BIN CARD" : "EDIT SHOW CARD") : (inBin ? "ADD BIN CARD" : "ADD SHOW CARD")}
        </h1>
        <p className="text-muted-foreground">
          {isEditMode ? "Update card details" : inBin ? "Add a $2–$20 card to the Bargain Bin" : "Add a premium card to your inventory"}
        </p>
      </div>

      {/* Info Callout - only show in create mode */}
      {!isEditMode && !inBin && (
        <Alert className="mb-6 bg-blue-50 dark:bg-blue-950/20 border-l-4 border-blue-500">
          <Info className="h-5 w-5 text-blue-500" />
          <AlertDescription className="ml-2 text-blue-900 dark:text-blue-100">
            Show cards are premium inventory items that you photograph and track
            individually. These are your best cards that you'll showcase at shows.
          </AlertDescription>
        </Alert>
      )}

      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className="bg-card shadow-card-shadow rounded-lg p-6 space-y-4"
      >
          {/* Front Photo */}
          <div>
            <label className="form-label">Front Photo (Optional)</label>
            {!frontPreview && !isEditMode && (
              <p className="mt-1 text-xs text-muted-foreground">Add the front (and back) and EndZone reads the card details for you.</p>
            )}
            <div className="mt-2">
              {!frontPreview ? (
                <div className="space-y-3">
                  {/* Take Photo Button */}
                  <Button
                    type="button"
                    onClick={() => setShowFrontCamera(true)}
                    className="w-full min-h-[44px] bg-primary hover:bg-primary/90 text-primary-foreground font-semibold uppercase"
                  >
                    <Camera className="mr-2 h-5 w-5" />
                    TAKE PHOTO
                  </Button>

                  {/* Choose Photo Button */}
                  <Button
                    type="button"
                    onClick={() => frontFileInputRef.current?.click()}
                    variant="outline"
                    className="w-full min-h-[44px] font-semibold uppercase"
                  >
                    <Upload className="mr-2 h-5 w-5" />
                    CHOOSE PHOTO
                  </Button>

                  {/* Hidden file input */}
                  <input
                    ref={frontFileInputRef}
                    type="file"
                    accept="image/jpeg,image/jpg,image/png,image/webp"
                    onChange={handleFrontPhotoSelect}
                    className="hidden"
                  />

                  <p className="text-xs text-gray-600 text-center">
                    JPG, PNG, or WebP. Max 10MB. Will be compressed.
                  </p>
                </div>
              ) : (
                <div className="relative inline-block">
                  <img
                    src={frontPreview}
                    alt="Front preview"
                    className="w-full max-w-full rounded-lg object-contain"
                  />
                  <button
                    type="button"
                    onClick={removeFrontPhoto}
                    className="absolute top-2 right-2 p-1 bg-destructive text-white rounded-full hover:bg-destructive/90"
                  >
                    <X size={16} />
                  </button>
                  {frontPhoto && (
                    <p className="text-xs text-gray-600 mt-1">
                      {frontPhoto.name} ({(frontPhoto.size / 1024 / 1024).toFixed(2)} MB)
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Back Photo */}
          <div>
            <label className="form-label">Back Photo (Optional)</label>
            <div className="mt-2">
              {!backPreview ? (
                <div className="space-y-3">
                  {/* Take Photo Button */}
                  <Button
                    type="button"
                    onClick={() => setShowBackCamera(true)}
                    className="w-full min-h-[44px] bg-primary hover:bg-primary/90 text-primary-foreground font-semibold uppercase"
                  >
                    <Camera className="mr-2 h-5 w-5" />
                    TAKE PHOTO
                  </Button>

                  {/* Choose Photo Button */}
                  <Button
                    type="button"
                    onClick={() => backFileInputRef.current?.click()}
                    variant="outline"
                    className="w-full min-h-[44px] font-semibold uppercase"
                  >
                    <Upload className="mr-2 h-5 w-5" />
                    CHOOSE PHOTO
                  </Button>

                  {/* Hidden file input */}
                  <input
                    ref={backFileInputRef}
                    type="file"
                    accept="image/jpeg,image/jpg,image/png,image/webp"
                    onChange={handleBackPhotoSelect}
                    className="hidden"
                  />

                  <p className="text-xs text-gray-600 text-center">
                    JPG, PNG, or WebP. Max 10MB. Will be compressed.
                  </p>
                </div>
              ) : (
                <div className="relative inline-block">
                  <img
                    src={backPreview}
                    alt="Back preview"
                    className="w-full max-w-full rounded-lg object-contain"
                  />
                  <button
                    type="button"
                    onClick={removeBackPhoto}
                    className="absolute top-2 right-2 p-1 bg-destructive text-white rounded-full hover:bg-destructive/90"
                  >
                    <X size={16} />
                  </button>
                  {backPhoto && (
                    <p className="text-xs text-gray-600 mt-1">
                      {backPhoto.name} ({(backPhoto.size / 1024 / 1024).toFixed(2)} MB)
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Card reader status */}
          {readState === "reading" && (
            <div className="flex items-start gap-3 rounded-lg border border-blue-300 bg-blue-50 p-3 text-blue-900" role="status">
              <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin" />
              <div>
                <p className="font-semibold">Reading card…</p>
                <p className="text-sm">Takes a few seconds. You can keep typing.</p>
              </div>
            </div>
          )}
          {(readState === "done" || readState === "graded") && (
            <div className="rounded-lg border border-green-300 bg-green-50 p-3 text-green-900" role="status">
              <p className="text-sm">
                {readState === "graded"
                  ? "Graded card read from the label. Grade and cert number filled in."
                  : "Card read. Green fields came from the photos."}{" "}
                Check anything marked ⚠, then add the lot and price.
              </p>
              <p className="mt-2 text-sm">
                <button type="button" onClick={() => void runRead()} className="font-semibold underline">Read again</button>
                {" · "}
                <button type="button" onClick={clearRead} className="font-semibold underline">Clear what was read</button>
              </p>
            </div>
          )}
          {(readState === "not_card" || readState === "limit" || readState === "error") && (
            <div className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-amber-900" role="status">
              <p className="text-sm">
                {readState === "not_card" && "This photo doesn't look like a trading card. Fill in the details by hand."}
                {readState === "limit" && "Today's card-reading limit is used up. Fill in the details by hand; reading is back tomorrow."}
                {readState === "error" && "Couldn't read the card just now. Fill in the details by hand, or try again."}
              </p>
              {readState !== "limit" && (
                <button type="button" onClick={() => void runRead()} className="mt-2 text-sm font-semibold underline">Read again</button>
              )}
            </div>
          )}
          {readState === "idle" && frontPreview && (isEditMode || readSeq.current > 0) && (
            <Button type="button" variant="outline" onClick={() => void runRead()} className="w-full min-h-[44px] font-semibold uppercase">
              <ScanLine className="mr-2 h-5 w-5" />
              Read card from photos
            </Button>
          )}

          {/* Select Lot */}
          <div>
            <label htmlFor="lot" className="form-label">Lot *</label>
            <Select 
              value={selectedLotId} 
              onValueChange={setSelectedLotId}
              disabled={isEditMode}
            >
              <SelectTrigger className="mt-2 min-h-[44px]">
                <SelectValue placeholder="Select lot this card came from" />
              </SelectTrigger>
              <SelectContent>
                {isEditMode && existingCard ? (
                  <SelectItem value={existingCard.lot_id}>
                    {existingCard.lots?.source || "Unknown Lot"}
                  </SelectItem>
                ) : (
                  lots?.map((lot) => (
                    <SelectItem key={lot.id} value={lot.id}>
                      {lot.source} - ${lot.total_cost} (
                      {formatBusinessDate(lot.purchase_date, "MMM dd, yyyy")})
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            <p className="text-xs text-gray-600 mt-1">
              {isEditMode ? "Lot cannot be changed in edit mode" : "Which purchase did this card come from?"}
            </p>
            {errors.lot && <p className="text-destructive text-sm mt-1">{errors.lot}</p>}
          </div>

          {/* Player Name */}
          <div>
            <label htmlFor="player-name" className="form-label">{isPokemon ? "Pokémon" : isPopCulture ? "Character" : "Player Name"} *<MarkBadge k="playerName" /></label>
            <Input
              id="player-name"
              type="text"
              value={playerName}
              onChange={(e) => {
                setPlayerName(e.target.value);
                markEdited("playerName");
                if (errors.playerName) setErrors({ ...errors, playerName: "" });
              }}
              placeholder={sport === "marvel" ? "Spider-Man" : sport === "disney" ? "Mickey Mouse" : isPokemon ? "Charizard ex" : "Dak Prescott"}
              maxLength={100}
              className={`mt-2 min-h-[44px] ${markInputClass("playerName")}`}
            />
            <MarkNote k="playerName" />
            {errors.playerName && (
              <p className="text-destructive text-sm mt-1">{errors.playerName}</p>
            )}
          </div>

          {/* Year */}
          <div>
            <label htmlFor="year" className="form-label">
              Year * <span className="text-xs text-gray-600 font-normal">(1950-{currentYear + 1})</span><MarkBadge k="year" />
            </label>
            <Input
              id="year"
              type="number"
              min="1950"
              max={currentYear + 1}
              value={year}
              onChange={(e) => {
                setYear(e.target.value);
                markEdited("year");
                if (errors.year) setErrors({ ...errors, year: "" });
              }}
              placeholder="2016"
              className={`mt-2 min-h-[44px] ${markInputClass("year")}`}
            />
            <MarkNote k="year" />
            {errors.year && <p className="text-destructive text-sm mt-1">{errors.year}</p>}
          </div>

          {/* Card Details - Collapsible Section */}
          <div className="border border-border rounded-lg p-4">
            <label className="form-label text-base font-semibold mb-3 block">
              Card Details (Optional)
            </label>
            <div className="space-y-3">
              <div>
                <label htmlFor="brand" className="form-label text-sm">
                  Brand<MarkBadge k="brand" />
                </label>
                <Input
                  id="brand"
                  type="text"
                  value={brand}
                  onChange={(e) => { setBrand(e.target.value); markEdited("brand"); }}
                  placeholder="Panini, Topps, Upper Deck..."
                  className={`mt-1 min-h-[44px] ${markInputClass("brand")}`}
                />
                <MarkNote k="brand" />
              </div>
              <div>
                <label htmlFor="set" className="form-label text-sm">
                  Set<MarkBadge k="set" />
                </label>
                <Input
                  id="set"
                  type="text"
                  value={set}
                  onChange={(e) => { setSet(e.target.value); markEdited("set"); }}
                  placeholder="Prizm, Donruss, Select..."
                  className={`mt-1 min-h-[44px] ${markInputClass("set")}`}
                />
                <MarkNote k="set" />
              </div>
              <div>
                <label htmlFor="card-number" className="form-label text-sm">
                  Card Number<MarkBadge k="cardNumber" />
                </label>
                <Input
                  id="card-number"
                  type="text"
                  value={cardNumber}
                  onChange={(e) => { setCardNumber(e.target.value); markEdited("cardNumber"); }}
                  placeholder="#145"
                  className={`mt-1 min-h-[44px] ${markInputClass("cardNumber")}`}
                />
                <MarkNote k="cardNumber" />
              </div>
              <div>
                <label htmlFor="parallel" className="form-label text-sm">
                  Parallel<MarkBadge k="parallel" />
                </label>
                <Input
                  id="parallel"
                  type="text"
                  value={parallel}
                  onChange={(e) => { setParallel(e.target.value); markEdited("parallel"); }}
                  placeholder="Silver, Gold... (blank for base)"
                  maxLength={40}
                  className={`mt-1 min-h-[44px] ${markInputClass("parallel")}`}
                />
                <MarkNote k="parallel" />
              </div>
              <div>
                <label htmlFor="serial-number" className="form-label text-sm">
                  Serial #<MarkBadge k="serialNumber" />
                </label>
                <Input
                  id="serial-number"
                  type="text"
                  value={serialNumber}
                  onChange={(e) => { setSerialNumber(e.target.value); markEdited("serialNumber"); }}
                  placeholder="e.g. 23/99"
                  maxLength={20}
                  className={`mt-1 min-h-[44px] ${markInputClass("serialNumber")}`}
                />
                <MarkNote k="serialNumber" />
              </div>
              <div className="flex flex-wrap gap-6">
                <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold">
                  <Checkbox
                    checked={rookie}
                    onCheckedChange={(v) => { setRookie(v === true); markEdited("rookie"); }}
                    className="h-5 w-5"
                  />
                  RC · Rookie<MarkBadge k="rookie" />
                </label>
                <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold">
                  <Checkbox
                    checked={autograph}
                    onCheckedChange={(v) => { setAutograph(v === true); markEdited("autograph"); }}
                    className="h-5 w-5"
                  />
                  Auto<MarkBadge k="autograph" />
                </label>
              </div>
              <div>
                <label htmlFor="condition" className="form-label text-sm">
                  Condition<MarkBadge k="condition" />
                </label>
                {/* Raw cards pick a word; a graded card (slab) picks "Graded" and enters company + grade,
                    saved as one value like "PSA 10" — that's what the website shows as the grade badge. */}
                <Select
                  value={gradedMode ? GRADED_CHOICE : condition}
                  onValueChange={(v) => {
                    // Radix reports "" when the value briefly isn't one of the choices (e.g. "PSA 9" arriving from
                    // the card reader or a Card check fix before graded mode switches on). Never a real pick.
                    if (!v) return;
                    if (v === GRADED_CHOICE) {
                      setGradedMode(true);
                      setCondition(`${gradeCompany} ${gradeValue}`.trim());
                    } else {
                      setGradedMode(false);
                      setCondition(v);
                    }
                    markEdited("condition");
                  }}
                >
                  <SelectTrigger id="condition" className={`mt-1 min-h-[44px] ${markInputClass("condition")}`}>
                    <SelectValue placeholder="Select condition" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={GRADED_CHOICE}>Graded (PSA, BGS, SGC…)</SelectItem>
                    {RAW_CONDITIONS.map((c) => (
                      <SelectItem key={c} value={c}>{c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {gradedMode && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="grade-company" className="text-xs text-muted-foreground">Grading company</label>
                      <Select
                        value={gradeCompany}
                        onValueChange={(v) => { setGradeCompany(v); setCondition(`${v} ${gradeValue}`.trim()); markEdited("condition"); }}
                      >
                        <SelectTrigger id="grade-company" className="mt-1 min-h-[44px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(GRADERS.includes(gradeCompany) ? GRADERS : [gradeCompany, ...GRADERS]).map((g) => (
                            <SelectItem key={g} value={g}>{g}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="grade-value" className="text-xs text-muted-foreground">Grade</label>
                      <Input
                        id="grade-value"
                        inputMode="decimal"
                        placeholder="10"
                        value={gradeValue}
                        maxLength={8}
                        onChange={(e) => {
                          const g = e.target.value.replace(/[^0-9.]/g, "");
                          setGradeValue(g);
                          setCondition(`${gradeCompany} ${g}`.trim());
                          markEdited("condition");
                        }}
                        className="mt-1 min-h-[44px]"
                        aria-invalid={gradeValue === ""}
                      />
                    </div>
                    {gradeValue === "" && (
                      <p className="col-span-2 text-xs text-destructive">Enter the grade on the slab, like 10 or 9.5.</p>
                    )}
                  </div>
                )}
                <MarkNote k="condition" />
                {certNumber.trim() && !gradedMode && (
                  <p className="mt-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950" data-testid="graded-hint">
                    This card has a cert number, so it's graded. Choose <strong>Graded</strong> and enter the grade from the
                    label. A label that says "MINT 9" is PSA 9; "GEM MT 10" is PSA 10.
                  </p>
                )}
              </div>
              {(certNumber || gradedMode) && (
                <div>
                  <label htmlFor="cert-number" className="form-label text-sm">
                    Cert #<MarkBadge k="certNumber" />
                  </label>
                  <Input
                    id="cert-number"
                    type="text"
                    inputMode="numeric"
                    value={certNumber}
                    onChange={(e) => { setCertNumber(e.target.value); markEdited("certNumber"); }}
                    maxLength={20}
                    className={`mt-1 min-h-[44px] ${markInputClass("certNumber")}`}
                  />
                  <MarkNote k="certNumber" />
                </div>
              )}
            </div>
          </div>

          {/* Cost Basis */}
          <div>
            <label htmlFor="cost-basis" className="form-label">Cost Basis (Optional)</label>
            <CurrencyInput
              id="cost-basis"
              value={costBasis}
              onChange={(e) => setCostBasis(e.target.value)}
              placeholder="Leave empty to auto-calculate"
              min={0}
              step={0.01}
              className="mt-2"
            />
            <p className="text-xs text-gray-600 mt-1">
              Card's cost from lot. Leave blank to calculate later.
            </p>
          </div>

          {/* Asking Price */}
          <div>
            <label htmlFor="asking-price" className="form-label">Asking Price *</label>
            <CurrencyInput
              id="asking-price"
              value={askingPrice}
              onChange={(e) => {
                setAskingPrice(e.target.value);
                if (errors.askingPrice) setErrors({ ...errors, askingPrice: "" });
              }}
              placeholder="25.00"
              min={0.01}
              step={0.01}
              className="mt-2"
            />
            <p className="text-xs text-gray-600 mt-1">
              What price will you list this card at?
            </p>
            {playerName.trim() && (
              <div className="mt-3">
                <p className="text-xs text-gray-600 mb-2">Check what it's selling for:</p>
                <PriceLookupButtons compact card={{ player_name: playerName, year, sport, brand, set, card_number: cardNumber,
                  parallel, serial_number: serialNumber, condition, autograph }} />
              </div>
            )}
            {errors.askingPrice && (
              <p className="text-destructive text-sm mt-1">{errors.askingPrice}</p>
            )}
            {binPriceNote && (
              <p className="text-sm text-amber-300 mt-1" data-testid="bin-price-note">{binPriceNote}</p>
            )}
          </div>

          {/* Website (cssportscards.com) */}
          <div className="rounded-lg border-2 border-primary p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold">Website</h2>
              {heldOnline && <Badge variant="outline">On hold online</Badge>}
            </div>
            <div className="flex items-center justify-between gap-4 min-h-[44px]">
              <label htmlFor="in-bargain-bin" className="flex-1">
                <span className="font-semibold block">Bargain Bin card</span>
                <span className="text-xs text-gray-600">
                  $2–$20 value card. Kept out of Show Cards and Shop the Case; no offers.
                </span>
              </label>
              <Switch
                id="in-bargain-bin"
                checked={inBin}
                onCheckedChange={setInBin}
                className="scale-125"
              />
            </div>
            <div className="flex items-center justify-between gap-4 min-h-[44px]">
              <label htmlFor="show-on-website" className="flex-1">
                <span className="font-semibold block">Show on cssportscards.com</span>
                <span className="text-xs text-gray-600">
                  Appears in {inBin ? "The Bargain Bin" : "Shop the Case"} within a minute of saving
                </span>
              </label>
              <Switch
                id="show-on-website"
                checked={websiteOn}
                disabled={!!websiteBlocker}
                onCheckedChange={setShowOnWebsite}
                className="scale-125"
              />
            </div>
            {!inBin && <div>
              <label htmlFor="offer-floor" className="form-label">
                Lowest offer to auto-accept ($)
              </label>
              <CurrencyInput
                id="offer-floor"
                value={offerFloor}
                onChange={(e) => setOfferFloor(e.target.value)}
                placeholder="Use default %"
                className="mt-2"
              />
              {offerFloorError ? (
                <p className="text-destructive text-sm mt-1">{offerFloorError}</p>
              ) : (
                <p className="text-xs text-muted-foreground mt-1" data-testid="offer-floor-help">
                  {offerFloor.trim()
                    ? `Offers of ${formatMoney(normalizeMoneyInput(offerFloor))} or more are accepted automatically. Lower offers come to you.`
                    : `Blank = ${pctToPercentText(floorPct)}% of asking${defaultFloor ? ` (${formatMoney(defaultFloor)})` : ""}`}
                  {websiteSettings && !websiteSettings.offers_enabled && " Offers are switched off on the website right now."}
                </p>
              )}
            </div>}
            {websiteBlocker && (
              <p className="text-sm rounded-md border border-amber-400 bg-amber-50 text-amber-900 px-3 py-2">
                {websiteBlocker}
                {showOnWebsite && " It will be taken off the website when you save."}
              </p>
            )}
            <div>
              <label htmlFor="website-sport" className="form-label">
                Sport {websiteOn && "*"}<MarkBadge k="sport" />
              </label>
              <Select value={sport} onValueChange={(v) => { setSport(v); markEdited("sport"); }}>
                <SelectTrigger id="website-sport" className={`mt-2 min-h-[44px] ${markInputClass("sport")}`}>
                  <SelectValue placeholder="Choose a sport" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="football">Football</SelectItem>
                  <SelectItem value="basketball">Basketball</SelectItem>
                  <SelectItem value="baseball">Baseball</SelectItem>
                  <SelectItem value="hockey">Hockey</SelectItem>
                  <SelectItem value="soccer">Soccer</SelectItem>
                  <SelectItem value="marvel">Marvel</SelectItem>
                  <SelectItem value="disney">Disney</SelectItem>
                  <SelectItem value="pokemon">Pokémon</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label htmlFor="website-team" className="form-label">
                {isPokemon ? "Series" : isPopCulture ? "Character / film" : "Team"} {websiteOn && "*"}<MarkBadge k="team" />
              </label>
              <Input
                id="website-team"
                value={team}
                onChange={(e) => { setTeam(e.target.value); markEdited("team"); }}
                list="website-team-options"
                maxLength={60}
                placeholder={isPokemon ? "e.g. Scarlet & Violet" : isPopCulture ? (sport === "marvel" ? "e.g. Spider-Man" : "e.g. The Lion King") : "e.g. Commanders"}
                className={`mt-2 min-h-[44px] ${markInputClass("team")}`}
              />
              <MarkNote k="sport" />
              <MarkNote k="team" />
              <datalist id="website-team-options">
                {(knownTeams || []).map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              {websiteOn && (sport === "" || team.trim() === "") && (
                <p className="text-sm text-destructive mt-1">Sport and team are needed to list on the website.</p>
              )}
            </div>
            {homefieldSport && (
              <div data-testid="homefield-picker">
                <label htmlFor="homefield" className="form-label">Homefield Advantage</label>
                <Select value={homefield} onValueChange={setHomefield}>
                  <SelectTrigger id="homefield" className="mt-2 min-h-[44px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">
                      {suggested ? `Automatic: ${stadiumName(suggested) || suggested}` : "Automatic: not a PA team"}
                    </SelectItem>
                    {(stadiums || []).map((st) => (
                      <SelectItem key={st.slug} value={st.slug}>
                        {st.name}{st.years_label ? ` (${st.years_label})` : ""}
                      </SelectItem>
                    ))}
                    <SelectItem value="pa_born">Born in PA (plays for another team)</SelectItem>
                    <SelectItem value="none">Keep out of Homefield Advantage</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1" data-testid="homefield-help">
                  {homefield === "none" ? "This card won't show on the Homefield Advantage page."
                    : homefield === "pa_born" ? "Shows under Born in PA on the Homefield Advantage page."
                    : homefieldShows ? `Shows under ${stadiumName(homefield === "auto" ? suggested : homefield)} on the Homefield Advantage page.`
                    : "Pennsylvania teams are placed by team and year. Pick a stadium or Born in PA to add this card."}
                </p>
              </div>
            )}
            {isPokemon && (
              <p className="text-xs text-muted-foreground" data-testid="pokemon-note">
                Pokémon cards show only on the Pokémon page: Showcase if $10+, Bargain Bin section if in the bin.
              </p>
            )}
            {isClock && !isPokemon && (
              <p className="text-xs text-muted-foreground" data-testid="clock-note">
                {cardYear} card: it also shows in Turn Back the Clock (1999 and earlier) on the website.
              </p>
            )}
            <p className="text-xs text-gray-600">
              Marking this card sold anywhere in EndZone takes it off the website automatically.
            </p>
          </div>

          {/* Card check */}
          <div className="rounded-lg border-2 border-border p-4 space-y-3" data-testid="card-check" aria-live="polite">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[hsl(var(--accent))]" />
              <h2 className="text-lg font-bold">Card check</h2>
              {readFields && <span className="text-xs text-muted-foreground">compared with the photos</span>}
            </div>
            {issues.length === 0 ? (
              <p className="text-sm text-green-300">
                {readFields ? "Everything matches the photos. Looks good." : "Nothing looks off. The photos get checked when you save."}
              </p>
            ) : (
              <ul className="space-y-2">
                {issues.map((i) => (
                  <li key={i.id}
                      className={`rounded-md border px-3 py-2 text-sm ${i.level === "fix"
                        ? "border-amber-400 bg-amber-50 text-amber-950" : "border-border text-muted-foreground"}`}>
                    <span className="flex items-start gap-2">
                      {i.level === "fix" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
                      <span className="flex-1">{i.message}</span>
                    </span>
                    {i.fix && (
                      <Button type="button" size="sm" variant="outline" className="mt-2 min-h-[40px]"
                              onClick={() => applyFix(i.fix!)}>
                        {i.fix.label}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Buttons */}
          <div className="flex gap-3 mt-6">
            <Button
              type="button"
              onClick={handleCancel}
              variant="outline"
              className="flex-1 min-h-[44px]"
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!isFormValid() || isSubmitting || checkingSave}
              className="flex-1 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold uppercase min-h-[44px]"
            >
              {checkingSave ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Checking card…
                </>
              ) : isSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {uploadProgress || (isEditMode ? "Updating..." : "Creating...")}
                </>
              ) : (
                isEditMode ? (inBin ? "UPDATE BIN CARD" : "UPDATE SHOW CARD") : (inBin ? "ADD BIN CARD" : "ADD SHOW CARD")
              )}
            </Button>
        </div>
      </form>

      {/* Save check: things that are probably wrong */}
      <AlertDialog open={!!saveIssues} onOpenChange={(o) => !o && setSaveIssues(null)}>
        <AlertDialogContent className="max-h-[85vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-foreground">Check {saveIssues?.length === 1 ? "this" : "these"} before saving</AlertDialogTitle>
            <AlertDialogDescription>
              The card check found {saveIssues?.length === 1 ? "something that looks" : "things that look"} wrong.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="space-y-2" data-testid="save-issues">
            {(saveIssues || []).map((i) => (
              <li key={i.id} className="rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                {i.message}
                {i.fix && (
                  <Button type="button" size="sm" variant="outline" className="mt-2 block min-h-[40px]"
                          onClick={() => applyFix(i.fix!)}>
                    {i.fix.label}
                  </Button>
                )}
              </li>
            ))}
            {saveIssues && saveIssues.length === 0 && (
              <li className="text-sm text-green-300">All fixed. Tap Save.</li>
            )}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Go back and edit</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-[44px]"
              onClick={() => {
                if (saveIssues && saveIssues.length > 0) skipCheck.current = true;
                setSaveIssues(null);
                setTimeout(() => formRef.current?.requestSubmit(), 0);
              }}
            >
              {saveIssues && saveIssues.length === 0 ? "Save" : "Save anyway"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Camera Modals */}
      {showFrontCamera && (
        <CameraCapture
          onCapture={handleFrontCameraCapture}
          onClose={() => setShowFrontCamera(false)}
          facingMode="environment"
        />
      )}

      {showBackCamera && (
        <CameraCapture
          onCapture={handleBackCameraCapture}
          onClose={() => setShowBackCamera(false)}
          facingMode="environment"
        />
      )}
    </PageContainer>
  );
}
