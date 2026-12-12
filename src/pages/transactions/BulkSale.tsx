import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAskNudges } from "@/components/nudges/NudgeProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CurrencyInput } from "@/components/forms/CurrencyInput";
import { LotSelector } from "@/components/forms/LotSelector";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { format } from "date-fns";
import { formatBusinessDate } from "@/lib/dateUtils";
import { DollarSign, Calendar, FileText, Loader2, Package, Hash, Info } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PageContainer } from "@/components/layout/AppLayout";
import { parseRequiredAmount } from "@/lib/numericUtils";
import { SalesChannelChips } from "@/components/forms/SalesChannelChips";
import { readLastSalesChannel, writeLastSalesChannel } from "@/lib/moneyConstants";
import { SaleExtraFields, buyerNameForSave, validateGrossAmount } from "@/components/forms/SaleExtraFields";
import { parseAmount } from "@/lib/numericUtils";

export default function BulkSale() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const askNudges = useAskNudges();
  const queryClient = useQueryClient();

  const [selectedLotId, setSelectedLotId] = useState<string>("");
  const [quantity, setQuantity] = useState<string>("");
  const [revenue, setRevenue] = useState<string>("");
  const [selectedShowId, setSelectedShowId] = useState<string>("");
  const [saleDate, setSaleDate] = useState<string>(format(new Date(), "yyyy-MM-dd"));
  const [notes, setNotes] = useState<string>("");
  const [salesChannel, setSalesChannel] = useState<string>(readLastSalesChannel());
  const [grossAmount, setGrossAmount] = useState<string>("");
  const [shippingOutOfPocket, setShippingOutOfPocket] = useState<string>("");
  const [buyerName, setBuyerName] = useState<string>("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: lots = [], isLoading: lotsLoading } = useQuery({
    queryKey: ["active-lots"],
    queryFn: async () => {
      const { data: user } = await supabase.auth.getUser();
      if (!user.user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("lots")
        .select("*")
        .eq("user_id", user.user.id)
        .eq("status", "active")
        .order("purchase_date", { ascending: false });

      if (error) throw error;
      return data || [];
    },
  });

  const { data: shows = [], isLoading: showsLoading } = useQuery({
    queryKey: ["active-planned-shows"],
    queryFn: async () => {
      const { data: user } = await supabase.auth.getUser();
      if (!user.user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("shows")
        .select("*")
        .eq("user_id", user.user.id)
        .in("status", ["active", "planned"])
        .order("show_date", { ascending: false });

      if (error) throw error;
      return data || [];
    },
  });

  // Keep entry fast: selecting a show means it sold at the show
  useEffect(() => {
    if (selectedShowId) setSalesChannel("card_show");
  }, [selectedShowId]);


  const submitMutation = useMutation({
    mutationFn: async () => {
      const { data: user } = await supabase.auth.getUser();
      if (!user.user) throw new Error("Not authenticated");

      const transactionData = {
        user_id: user.user.id,
        transaction_type: "bulk_sale",
        lot_id: selectedLotId,
        quantity: parseInt(quantity),
        revenue: parseRequiredAmount(revenue),
        show_id: selectedShowId || null,
        transaction_date: saleDate,
        sales_channel: salesChannel,
        buyer_name: buyerNameForSave(salesChannel, buyerName),
        gross_amount: parseAmount(grossAmount),
        shipping_out_of_pocket: parseAmount(shippingOutOfPocket),
        notes: notes.trim() || null,
      };

      const { data, error } = await supabase
        .from("transactions")
        .insert(transactionData)
        .select();

      if (error) throw error;
      return data;
    },
    onSuccess: async (saved) => {
      writeLastSalesChannel(salesChannel);
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["active-lots"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardMetrics"] });
      queryClient.invalidateQueries({ queryKey: ["expensesList"] });
      queryClient.invalidateQueries({ queryKey: ["expenseSummary"] });

      toast({
        title: "Bulk sale recorded",
        description: "Transaction has been saved successfully",
      });

      navigate("/lots");
      // 0045: welcome card for a new show / in-person / Facebook buyer.
      askNudges("sale_saved", saved?.[0]?.id);
    },
    onError: (error: any) => {
      toast({
        title: "Error recording bulk sale",
        description: error.message || "Please try again",
        variant: "destructive",
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // Client-side validation
    const newErrors: Record<string, string> = {};

    if (!selectedLotId) newErrors.lot = "Please select a lot";
    if (!quantity || parseInt(quantity) <= 0) newErrors.quantity = "Please enter a valid quantity";
    if (!revenue || parseFloat(revenue) <= 0) newErrors.revenue = "Please enter valid revenue";
    if (!saleDate) newErrors.date = "Please select a date";
    if (!salesChannel) newErrors.salesChannel = "Please choose where this sold";
    const grossError = validateGrossAmount(revenue, grossAmount);
    if (grossError) newErrors.grossAmount = grossError;

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      toast({
        title: "Validation Error",
        description: "Please fill in all required fields correctly",
        variant: "destructive",
      });
      return;
    }
    
    // Submit transaction
    submitMutation.mutate();
  };

  return (
    <PageContainer maxWidth="2xl">
      <div className="bg-card shadow-card-shadow rounded-lg p-6 md:p-8">
      {/* Header */}
      <h1 className="text-h1 mb-2">RECORD BULK SALE</h1>
      <p className="text-gray-600 mb-6">Record sale of common cards from inventory</p>

      {/* Informational Alert */}
      <Alert className="mb-6">
        <Info className="h-4 w-4" />
        <AlertDescription>
          Recording bulk sales for multiple lots? Record each lot sale separately to maintain accurate per-lot profit tracking.
        </AlertDescription>
      </Alert>

      {/* Bulk Sale Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Primary Lot Selection */}
        <div>
          <label htmlFor="lot-select" className="form-label">Primary Lot *</label>
          <LotSelector
            lots={lots}
            selectedLotId={selectedLotId}
            onSelect={(value) => {
              setSelectedLotId(value);
              setErrors((prev) => ({ ...prev, lot: "" }));
            }}
            disabled={lotsLoading}
            error={errors.lot}
            placeholder={lotsLoading ? "Loading lots..." : "Select lot"}
          />
          {errors.lot && <p className="text-sm text-red-500 mt-1">{errors.lot}</p>}
        </div>

        {/* Quantity */}
        <div>
          <label htmlFor="quantity" className="form-label">Quantity Sold *</label>
          <div className="relative">
            <Hash className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-500" />
            <Input
              id="quantity"
              type="number"
              min="1"
              step="1"
              value={quantity}
              onChange={(e) => {
                setQuantity(e.target.value);
                setErrors((prev) => ({ ...prev, quantity: "" }));
              }}
              placeholder="Enter number of cards sold"
              className={`pl-10 min-h-[44px] ${errors.quantity ? "border-red-500" : ""}`}
            />
          </div>
          {errors.quantity && <p className="text-sm text-red-500 mt-1">{errors.quantity}</p>}
        </div>

        {/* Revenue */}
        <div>
          <label htmlFor="revenue" className="form-label">Amount you received (net) *</label>
          <CurrencyInput
            id="revenue"
            value={revenue}
            onChange={(e) => {
              setRevenue(e.target.value);
              setErrors((prev) => ({ ...prev, revenue: "", grossAmount: "" }));
            }}
            placeholder="0.00"
            className={errors.revenue ? "border-red-500" : ""}
          />
          <p className="text-xs text-muted-foreground mt-1">
            What actually hit your account, after platform fees.
          </p>
          {errors.revenue && <p className="text-sm text-red-500 mt-1">{errors.revenue}</p>}
        </div>

        {/* Show Selection (Optional) */}
        <div>
          <label htmlFor="show-select" className="form-label">Show (Optional)</label>
          <Select
            value={selectedShowId || "none"}
            onValueChange={(value) => setSelectedShowId(value === "none" ? "" : value)}
            disabled={showsLoading}
          >
            <SelectTrigger className="w-full min-h-[44px]">
              <SelectValue placeholder={showsLoading ? "Loading shows..." : "Select show (optional)"} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No show</SelectItem>
              {shows.map((show) => (
                <SelectItem key={show.id} value={show.id}>
                  {show.name} - {formatBusinessDate(show.show_date, "MMM d, yyyy")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Sales Channel */}
        <SalesChannelChips
          value={salesChannel}
          onChange={(value) => {
            setSalesChannel(value);
            setErrors((prev) => ({ ...prev, salesChannel: "" }));
          }}
          error={errors.salesChannel}
        />

        {/* Gross amount + out-of-pocket postage (both optional) */}
        <SaleExtraFields
                buyer={buyerName}
                onBuyerChange={setBuyerName}
          idPrefix="bulk-sale"
          channel={salesChannel}
          net={revenue}
          gross={grossAmount}
          onGrossChange={(value) => {
            setGrossAmount(value);
            setErrors((prev) => ({ ...prev, grossAmount: "" }));
          }}
          postage={shippingOutOfPocket}
          onPostageChange={setShippingOutOfPocket}
          grossError={errors.grossAmount}
        />

        {/* Sale Date */}
        <div>
          <label htmlFor="sale-date" className="form-label">Sale Date *</label>
          <div className="relative">
            <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-500" />
            <Input
              id="sale-date"
              type="date"
              value={saleDate}
              onChange={(e) => {
                setSaleDate(e.target.value);
                setErrors((prev) => ({ ...prev, date: "" }));
              }}
              max={format(new Date(), "yyyy-MM-dd")}
              className={`pl-10 min-h-[44px] ${errors.date ? "border-red-500" : ""}`}
            />
          </div>
          {errors.date && <p className="text-sm text-red-500 mt-1">{errors.date}</p>}
        </div>

        {/* Notes */}
        <div>
          <label htmlFor="notes" className="form-label">Notes (Optional)</label>
          <div className="relative">
            <FileText className="absolute left-3 top-3 h-5 w-5 text-gray-500" />
            <Textarea
              id="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add any additional notes..."
              className="pl-10 min-h-[100px]"
            />
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex gap-4 pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate("/lots")}
            className="flex-1"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={submitMutation.isPending}
            className="flex-1 bg-[#041E42] hover:bg-[#0A2E63] text-white"
          >
            {submitMutation.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Recording...
              </>
            ) : (
              <>
                <DollarSign className="mr-2 h-4 w-4" />
                RECORD SALE
              </>
            )}
          </Button>
        </div>
      </form>
    </div>
    </PageContainer>
  );
}
