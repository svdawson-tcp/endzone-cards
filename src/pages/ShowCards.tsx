import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/fetchAll";
import { ImageIcon, Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { DeleteShowCardDialog } from "@/components/showCards/DeleteShowCardDialog";
import { ReleaseHoldButton } from "@/components/showCards/ReleaseHoldButton";
import { formatBusinessDate } from "@/lib/dateUtils";
import { isFuture } from "@/lib/webShop";

/** The Show Cards list. With `bin`, the same list for Bargain Bin cards ($2–$20 value cards kept apart from the case). */
const ShowCards = ({ bin = false }: { bin?: boolean }) => {
  const navigate = useNavigate();
  const addRoute = bin ? "/show-cards/new?bin=1" : "/show-cards/new";
  const [statusFilter, setStatusFilter] = useState("available");
  const [searchQuery, setSearchQuery] = useState("");

  // Use mentor access context
  const { getEffectiveUserId } = useMentorAccess();

  const { data: showCards = [], isLoading } = useQuery({
    queryKey: ["show-cards"],
    queryFn: async () => {
      const userId = await getEffectiveUserId();

      // All of them, not just the first 1,000 (fetchAllRows pages past Supabase's row cap)
      return fetchAllRows((from, to) =>
        supabase
          .from("show_cards")
          .select(`
            *,
            lots!show_cards_lot_id_fkey(source),
            transactions!left(transaction_date, revenue)
          `)
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      );
    },
  });

  const filteredCards = useMemo(() => {
    let filtered = showCards.filter(card => !!card.in_bargain_bin === bin);

    if (statusFilter !== "all") {
      filtered = filtered.filter(card => card.status === statusFilter);
    }

    if (searchQuery) {
      filtered = filtered.filter(card =>
        card.player_name?.toLowerCase().includes(searchQuery.toLowerCase())
      );
    }

    // Sort by price: asking_price for available, transaction revenue for sold
    filtered = [...filtered].sort((a, b) => {
      const getPrice = (card: any) => {
        if (card.status === "sold" && card.transactions?.[0]?.revenue) {
          return Number(card.transactions[0].revenue);
        }
        return Number(card.asking_price) || 0;
      };
      return getPrice(b) - getPrice(a);
    });

    return filtered;
  }, [showCards, statusFilter, searchQuery, bin]);

  const binStats = useMemo(() => {
    const avail = showCards.filter(c => c.in_bargain_bin && c.status === "available");
    return {
      count: avail.length,
      value: avail.reduce((t, c) => t + (Number(c.asking_price) || 0), 0),
      online: avail.filter(c => c.show_on_website).length,
    };
  }, [showCards]);
  const hasAny = showCards.some(card => !!card.in_bargain_bin === bin);

  const getStatusBadgeVariant = (status: string) => {
    switch (status) {
      case "available":
        return "default";
      case "sold":
        return "outline";
      case "combined":
        return "secondary";
      case "lost":
        return "destructive";
      default:
        return "secondary";
    }
  };

  if (isLoading) {
    return (
      <div className="bg-[hsl(var(--bg-page))] flex items-center justify-center">
        <div className="text-[hsl(var(--text-body))]">Loading show cards...</div>
      </div>
    );
  }

  return (
    <div className="bg-[hsl(var(--bg-page))]">
      <div className="max-w-7xl mx-auto px-4 py-8 space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-6 mb-8">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <h1 className="page-title">{bin ? "BARGAIN BIN" : "SHOW CARDS"}</h1>
              {bin && (
                <p className="text-sm text-muted-foreground mt-1" data-testid="bin-stats">
                  {binStats.count} {binStats.count === 1 ? "card" : "cards"} · ${binStats.value.toFixed(2)} asking · {binStats.online} on the website
                </p>
              )}
            </div>
            <Button
              onClick={() => navigate(addRoute)}
              className="min-h-[44px] bg-[#041E42] hover:bg-[#0A2E63] text-white font-semibold uppercase"
            >
              {bin ? "ADD BIN CARD" : "ADD SHOW CARD"}
            </Button>
          </div>
          
          {/* Mobile Filter Dropdown - only visible on mobile */}
          <div className="md:hidden">
            <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="available">Available</SelectItem>
                <SelectItem value="sold">Sold</SelectItem>
                <SelectItem value="combined">Combined/Lost</SelectItem>
                <SelectItem value="all">All</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Filters */}
        <Card>
          <CardContent className="p-4 space-y-4">
            {/* Search */}
            <Input
              placeholder="Search by player name..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="min-h-[44px] bg-card text-foreground border-border placeholder:text-muted-foreground"
            />

            {/* Status Filter Tabs - hidden on mobile, visible on desktop */}
            <div className="hidden md:flex gap-2 overflow-x-auto">
              {[
                { value: "available", label: "Available" },
                { value: "sold", label: "Sold" },
                { value: "combined", label: "Combined/Lost" },
                { value: "all", label: "All" },
              ].map((filter) => (
                <Button
                  key={filter.value}
                  variant={statusFilter === filter.value ? "default" : "outline"}
                  onClick={() => setStatusFilter(filter.value)}
                  className="min-h-[44px] whitespace-nowrap"
                >
                  {filter.label}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Cards Grid */}
        {!hasAny ? (
          <div className="text-center py-12">
            <Card className="max-w-md mx-auto">
              <CardContent className="pt-6">
                <Package className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
                <h3 className="text-h3 mb-2">{bin ? "The Bargain Bin is empty" : "No Show Cards Yet"}</h3>
                <p className="text-[hsl(var(--text-body))] mb-4">
                  {bin
                    ? "Add $2–$20 value cards here. They sell on the website in The Bargain Bin, not in Shop the Case."
                    : "Add your first premium card to start tracking inventory"}
                </p>
                <Button onClick={() => navigate(addRoute)}>{bin ? "ADD BIN CARD" : "ADD SHOW CARD"}</Button>
              </CardContent>
            </Card>
          </div>
        ) : filteredCards.length === 0 ? (
          <div className="text-center py-12">
            <Card className="max-w-md mx-auto">
              <CardContent className="pt-6">
                <p className="text-[hsl(var(--text-body))]">No cards match your filters</p>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className={bin
            ? "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3"
            : "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"}>
            {filteredCards.map((card) => (
              <Card
                key={card.id}
                className="cursor-pointer hover:shadow-lg transition-shadow"
                onClick={() => navigate(`/show-cards/${card.id}`)}
              >
                <CardContent className={bin ? "p-3" : "p-4"}>
                  {/* Photo */}
                  {card.photo_front_url ? (
                    <img
                      src={card.photo_front_url}
                      className={`w-full ${bin ? "h-40" : "h-64"} object-cover rounded-lg mb-3`}
                      loading="lazy"
                      decoding="async"
                      alt={`${card.player_name} card front`}
                    />
                  ) : (
                    <div className={`w-full ${bin ? "h-40" : "h-64"} bg-muted rounded-lg flex items-center justify-center mb-3`}>
                      <ImageIcon className="h-16 w-16 text-muted-foreground" />
                    </div>
                  )}

                  {/* Card Info */}
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1">
                        <h3 className={`font-bold ${bin ? "text-base" : "text-lg"}`}>{card.player_name}</h3>
                        <p className="text-sm text-[hsl(var(--text-body))]">{card.year}</p>
                      </div>
                      <div className={`flex items-center gap-1 ${bin ? "flex-wrap justify-end" : ""}`}>
                        <Badge variant={getStatusBadgeVariant(card.status)}>
                          {card.status}
                        </Badge>
                        {isFuture(card.held_until) && (
                          <Badge variant="outline" className="whitespace-nowrap">On hold online</Badge>
                        )}
                        <DeleteShowCardDialog showCard={card} />
                      </div>
                    </div>

                    <p className="text-xs text-[hsl(var(--text-secondary))]">From: {card.lots?.source}</p>

                    {card.status === "sold" && (card as any).transactions?.[0]?.transaction_date && (
                      <p className="text-xs text-[hsl(var(--text-secondary))]">
                        Sold: {formatBusinessDate((card as any).transactions[0].transaction_date, "MMM d, yyyy")}
                      </p>
                    )}

                    {card.status === "available" && card.asking_price && (
                      <p className="text-sm font-semibold text-[hsl(var(--metric-positive))]">
                        Asking: ${Number(card.asking_price).toFixed(2)}
                      </p>
                    )}

                    <ReleaseHoldButton cardId={card.id} playerName={card.player_name} heldUntil={card.held_until} />

                    {card.status === "sold" && (card as any).transactions?.[0]?.revenue && (
                      <p className="text-sm font-semibold text-[hsl(var(--metric-positive))]">
                        Sold: ${Number((card as any).transactions[0].revenue).toFixed(2)}
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default ShowCards;
