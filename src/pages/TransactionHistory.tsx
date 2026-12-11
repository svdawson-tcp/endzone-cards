import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/fetchAll";
import { format } from "date-fns";
import { formatBusinessDate, toDateInputValue } from "@/lib/dateUtils";
import { CASH_TYPE_LABELS } from "@/lib/moneyConstants";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { 
  Receipt, 
  Download,
  Filter,
  Search,
  Calendar,
  DollarSign,
  MoreVertical
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LotReassignmentDialog } from "@/components/LotReassignmentDialog";
import { ShowReassignmentDialog } from "@/components/ShowReassignmentDialog";
import { DateNotesEditDialog } from "@/components/DateNotesEditDialog";
import { DeleteTransactionDialog } from "@/components/DeleteTransactionDialog";

type TransactionType =
  | "show_card_sale"
  | "bulk_sale"
  | "disposition"
  | "deposit"
  | "withdrawal"
  | "adjustment"
  | "owner_contribution"
  | "owner_draw"
  | "reimbursement"
  | "transfer"
  | "tax_payment"
  | "interest";
type FilterCategory = "all" | "sales" | "cash";
type SortOption = "date-desc" | "date-asc" | "amount-desc" | "amount-asc";

interface BaseTransaction {
  id: string;
  transaction_type: TransactionType;
  notes: string | null;
  created_at: string;
  source: "sales" | "cash";
}

interface SalesTransaction extends BaseTransaction {
  source: "sales";
  revenue: number;
  quantity: number | null;
  show_id: string | null;
  lot_id: string | null;
  show_card_id: string | null;
  transaction_date?: string;
  sales_channel?: string | null;
  gross_amount?: number | null;
  platform_fee?: number | null;
  buyer_name?: string | null;
  shows?: { name: string } | null;
  lots?: { source: string } | null;
  show_cards?: { player_name: string; year: string | null } | null;
  correction_count: number | null;
  correction_note: string | null;
  corrected_at: string | null;
}

interface CashTransaction extends BaseTransaction {
  source: "cash";
  amount: number;
  entry_date: string;
  account_id: string | null;
  transfer_group_id: string | null;
  cash_accounts?: { name: string } | null;
  transferFromName?: string | null;
  transferToName?: string | null;
}

type Transaction = SalesTransaction | CashTransaction;

/** Offline channels where the buyer name has to be typed in (website orders save it automatically). */
const BUYER_CHANNELS = ["facebook", "card_show", "in_person"];
/** The Buyer box went live Nov 26, 2026 (0037); older sales never had a way to record one, so don't flag them. */
const BUYER_TRACKING_START = "2026-11-26T00:00:00Z";

/** True for a sale that should have a buyer name but doesn't. */
const isMissingBuyer = (tx: SalesTransaction) =>
  !tx.buyer_name &&
  BUYER_CHANNELS.includes(tx.sales_channel || "") &&
  tx.created_at >= BUYER_TRACKING_START;

export default function TransactionHistory() {
  const [filterCategory, setFilterCategory] = useState<FilterCategory>("all");
  const [sortOption, setSortOption] = useState<SortOption>("date-desc");
  const [searchTerm, setSearchTerm] = useState("");
  const [reassignDialogOpen, setReassignDialogOpen] = useState(false);
  const [showReassignDialogOpen, setShowReassignDialogOpen] = useState(false);
  const [dateNotesDialogOpen, setDateNotesDialogOpen] = useState(false);
  const [selectedTransaction, setSelectedTransaction] = useState<{
    id: string;
    lotId: string | null;
    lotName: string | null;
    showId: string | null;
    showName: string | null;
    revenue: number;
  } | null>(null);
  const [selectedDateNotesTransaction, setSelectedDateNotesTransaction] = useState<{
    id: string;
    date: string;
    notes: string | null;
    buyer: string | null;
    channel: string | null;
  } | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [selectedDeleteTransaction, setSelectedDeleteTransaction] = useState<{
    id: string;
    transactionType: string;
    revenue: number;
    showCardId?: string | null;
  } | null>(null);

  // Use mentor access context
  const { getEffectiveUserId } = useMentorAccess();

  const { data: transactions = [], isLoading } = useQuery({
    queryKey: ["all-transactions"],
    queryFn: async () => {
      const userId = await getEffectiveUserId();

      // Fetch sales transactions (exclude deleted)
      // All of them, not just the first 1,000 (fetchAllRows pages past Supabase's row cap)
      const salesData = await fetchAllRows((from, to) =>
        supabase
          .from("transactions")
          .select(`
            *,
            shows(name),
            lots(source),
            show_cards(player_name, year)
          `)
          .eq("user_id", userId)
          .or("deleted.is.null,deleted.eq.false")
          .order("transaction_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      );

      // Fetch manual cash entries (exclude auto-generated ones)
      const cashData = await fetchAllRows((from, to) =>
        supabase
          .from("cash_transactions")
          .select("*, cash_accounts(name)")
          .eq("user_id", userId)
          .in("transaction_type", [
            "deposit",
            "withdrawal",
            "adjustment",
            "owner_contribution",
            "owner_draw",
            "reimbursement",
            "transfer",
            "tax_payment",
            "interest",
          ])
          .order("entry_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      );

      // A transfer is two rows; show it once, from → to
      const cashRows = (cashData || []) as any[];
      const transferGroups = new Map<string, any[]>();
      cashRows.forEach((row) => {
        if (row.transfer_group_id) {
          const group = transferGroups.get(row.transfer_group_id) || [];
          group.push(row);
          transferGroups.set(row.transfer_group_id, group);
        }
      });

      const seenGroups = new Set<string>();
      const cashEntries = cashRows.reduce<any[]>((acc, row) => {
        if (!row.transfer_group_id) {
          acc.push({ ...row, source: "cash" as const });
          return acc;
        }
        if (seenGroups.has(row.transfer_group_id)) return acc;
        seenGroups.add(row.transfer_group_id);
        const group = transferGroups.get(row.transfer_group_id) || [];
        const outRow = group.find((r) => Number(r.amount) < 0) || row;
        const inRow = group.find((r) => Number(r.amount) > 0) || row;
        acc.push({
          ...inRow,
          source: "cash" as const,
          transferFromName: outRow.cash_accounts?.name || null,
          transferToName: inRow.cash_accounts?.name || null,
        });
        return acc;
      }, []);

      // Merge and sort by business date
      const allTransactions: Transaction[] = [
        ...(salesData || []).map(t => ({ 
          ...t, 
          source: "sales" as const,
          transaction_type: t.transaction_type as TransactionType
        })),
        ...cashEntries.map(t => ({
          ...t,
          transaction_type: t.transaction_type as TransactionType
        }))
      ].sort((a, b) => {
        const aDate = a.source === "sales"
          ? toDateInputValue((a as SalesTransaction).transaction_date || a.created_at)
          : (a as CashTransaction).entry_date;
        const bDate = b.source === "sales"
          ? toDateInputValue((b as SalesTransaction).transaction_date || b.created_at)
          : (b as CashTransaction).entry_date;
        return bDate.localeCompare(aDate);
      });

      return allTransactions;
    },
  });

  const filteredTransactions = transactions.filter((tx) => {
    // Filter by category
    if (filterCategory === "sales") {
      if (tx.source !== "sales") return false;
    } else if (filterCategory === "cash") {
      if (tx.source !== "cash") return false;
    }

    // Search filtering
    if (searchTerm) {
      const searchLower = searchTerm.toLowerCase();
      const matchesNotes = tx.notes?.toLowerCase().includes(searchLower);
      
      if (tx.source === "sales") {
        const salesTx = tx as SalesTransaction;
        const matchesLot = salesTx.lots?.source?.toLowerCase().includes(searchLower);
        const matchesShow = salesTx.shows?.name?.toLowerCase().includes(searchLower);
        const matchesCard = salesTx.show_cards?.player_name?.toLowerCase().includes(searchLower);
        const matchesAmount = salesTx.revenue.toString().includes(searchLower);
        
        if (!matchesNotes && !matchesLot && !matchesShow && !matchesCard && !matchesAmount) {
          return false;
        }
      } else {
        const cashTx = tx as CashTransaction;
        const matchesAmount = Math.abs(cashTx.amount).toString().includes(searchLower);
        
        if (!matchesNotes && !matchesAmount) {
          return false;
        }
      }
    }

    return true;
  });

  const businessDateOf = (tx: Transaction): string =>
    tx.source === "sales"
      ? toDateInputValue((tx as SalesTransaction).transaction_date || tx.created_at)
      : (tx as CashTransaction).entry_date;

  const sortedTransactions = [...filteredTransactions].sort((a, b) => {
    switch (sortOption) {
      case "date-desc":
        return businessDateOf(b).localeCompare(businessDateOf(a));
      case "date-asc":
        return businessDateOf(a).localeCompare(businessDateOf(b));
      case "amount-desc": {
        const aAmount = a.source === "sales" ? (a as SalesTransaction).revenue : Math.abs((a as CashTransaction).amount);
        const bAmount = b.source === "sales" ? (b as SalesTransaction).revenue : Math.abs((b as CashTransaction).amount);
        return bAmount - aAmount;
      }
      case "amount-asc": {
        const aAmount = a.source === "sales" ? (a as SalesTransaction).revenue : Math.abs((a as CashTransaction).amount);
        const bAmount = b.source === "sales" ? (b as SalesTransaction).revenue : Math.abs((b as CashTransaction).amount);
        return aAmount - bAmount;
      }
      default:
        return 0;
    }
  });

  const totalRevenue = filteredTransactions
    .filter(tx => tx.source === "sales" && tx.transaction_type !== "disposition")
    .reduce((sum, tx) => sum + Number((tx as SalesTransaction).revenue), 0);

  const counts = {
    all: transactions.length,
    sales: transactions.filter(tx => tx.source === "sales").length,
    cash: transactions.filter(tx => tx.source === "cash").length,
    show_card_sale: transactions.filter(tx => tx.transaction_type === "show_card_sale").length,
    bulk_sale: transactions.filter(tx => tx.transaction_type === "bulk_sale").length,
  };

  const cashAccountLabel = (tx: CashTransaction): string => {
    if (tx.transaction_type === "transfer") {
      return `${tx.transferFromName || "?"} → ${tx.transferToName || "?"}`;
    }
    return tx.cash_accounts?.name || "-";
  };

  const handleExport = () => {
    const headers = ["Date", "Type", "Source", "Lot", "Show", "Account", "Amount", "Buyer Paid", "Platform Fee", "Quantity", "Notes"];
    const rows = sortedTransactions.map(tx => {
      if (tx.source === "sales") {
        const salesTx = tx as SalesTransaction;
        return [
          salesTx.transaction_date
            ? formatBusinessDate(salesTx.transaction_date, "yyyy-MM-dd")
            : formatBusinessDate(toDateInputValue(tx.created_at), "yyyy-MM-dd"),
          CASH_TYPE_LABELS[tx.transaction_type] || tx.transaction_type,
          "sales",
          tx.transaction_type === "show_card_sale" && salesTx.show_cards
            ? `${salesTx.show_cards.player_name} (${salesTx.show_cards.year || ""})`
            : salesTx.lots?.source || "-",
          salesTx.shows?.name || "-",
          "-",
          salesTx.revenue.toFixed(2),
          salesTx.gross_amount != null ? Number(salesTx.gross_amount).toFixed(2) : "",
          salesTx.platform_fee != null ? Number(salesTx.platform_fee).toFixed(2) : "",
          salesTx.quantity || "-",
          tx.notes || "-"
        ];
      } else {
        const cashTx = tx as CashTransaction;
        return [
          formatBusinessDate(cashTx.entry_date, "yyyy-MM-dd"),
          CASH_TYPE_LABELS[tx.transaction_type] || tx.transaction_type,
          "cash",
          "-",
          "-",
          cashAccountLabel(cashTx),
          cashTx.amount.toFixed(2),
          "",
          "",
          "-",
          tx.notes || "-"
        ];
      }
    });


    const csv = [
      headers.join(","),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
    ].join("\n");

    const blob = new Blob([csv], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `transactions-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
  };

  const getTypeBadge = (type: TransactionType) => {
    switch (type) {
      case "show_card_sale":
        return { label: "Premium Sale", className: "bg-[hsl(var(--navy-base))] text-white" };
      case "bulk_sale":
        return { label: "Bulk Sale", className: "bg-green-600 text-white" };
      case "disposition":
        return { label: "Disposition", className: "bg-gray-500 text-white" };
      case "deposit":
        return { label: CASH_TYPE_LABELS.deposit, className: "bg-green-600 text-white" };
      case "withdrawal":
        return { label: CASH_TYPE_LABELS.withdrawal, className: "bg-red-600 text-white" };
      case "adjustment":
        return { label: CASH_TYPE_LABELS.adjustment, className: "bg-yellow-600 text-white" };
      case "owner_contribution":
        return { label: CASH_TYPE_LABELS.owner_contribution, className: "bg-green-700 text-white" };
      case "owner_draw":
        return { label: CASH_TYPE_LABELS.owner_draw, className: "bg-red-700 text-white" };
      case "reimbursement":
        return { label: CASH_TYPE_LABELS.reimbursement, className: "bg-orange-600 text-white" };
      case "transfer":
        return { label: CASH_TYPE_LABELS.transfer, className: "bg-blue-600 text-white" };
      case "tax_payment":
        return { label: CASH_TYPE_LABELS.tax_payment, className: "bg-purple-700 text-primary-foreground" };
      case "interest":
        return { label: CASH_TYPE_LABELS.interest, className: "bg-green-600 text-primary-foreground" };
      default:
        return { label: CASH_TYPE_LABELS[type] || type, className: "bg-gray-500 text-white" };
    }
  };

  const getAmountDisplay = (tx: Transaction) => {
    if (tx.source === "sales") {
      const salesTx = tx as SalesTransaction;
      const isDisposition = tx.transaction_type === "disposition";
      return (
        <span className={isDisposition ? "text-[hsl(var(--text-secondary))]" : "text-[hsl(var(--metric-positive))] font-semibold"}>
          {isDisposition ? "" : "+"}${salesTx.revenue.toFixed(2)}
        </span>
      );
    } else {
      const cashTx = tx as CashTransaction;
      if (cashTx.transaction_type === "transfer") {
        return (
          <span className="text-[hsl(var(--text-body))] font-semibold">
            ${Math.abs(cashTx.amount).toFixed(2)}
          </span>
        );
      }
      const isPositive = cashTx.amount >= 0;
      return (
        <span className={isPositive ? "text-[hsl(var(--metric-positive))] font-semibold" : "text-[hsl(var(--metric-negative))] font-semibold"}>
          {isPositive ? "+" : "−"}${Math.abs(cashTx.amount).toFixed(2)}
        </span>
      );
    }
  };

  return (
    <div className="bg-[hsl(var(--bg-page))]">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="mb-8">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4 mb-6">
            <div>
              {/* Page Title - Uses page-title class for white text on dark background */}
              <h1 className="page-title text-[hsl(var(--text-primary))] mb-2">TRANSACTION HISTORY</h1>
              <p className="text-muted-foreground">
                Complete audit trail of all financial transactions
              </p>
            </div>
            <Button
              onClick={handleExport}
              variant="outline"
              disabled={sortedTransactions.length === 0}
            >
              <Download className="mr-2 h-4 w-4" />
              Export CSV
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <div className="bg-card border border-border shadow-md rounded-lg p-4">
              <div className="text-sm text-muted-foreground mb-1">Total Transactions</div>
              <div className="text-2xl font-bold text-foreground">{filteredTransactions.length}</div>
            </div>
            <div className="bg-card border border-border shadow-md rounded-lg p-4">
              <div className="text-sm text-muted-foreground mb-1">Total Revenue</div>
              <div className="text-2xl font-bold text-[hsl(var(--metric-positive))]">
                ${totalRevenue.toFixed(2)}
              </div>
            </div>
            <div className="bg-card border border-border shadow-md rounded-lg p-4">
              <div className="text-sm text-muted-foreground mb-1">Premium Sales</div>
              <div className="text-2xl font-bold text-foreground">{counts.show_card_sale}</div>
            </div>
            <div className="bg-card border border-border shadow-md rounded-lg p-4">
              <div className="text-sm text-muted-foreground mb-1">Bulk Sales</div>
              <div className="text-2xl font-bold text-foreground">{counts.bulk_sale}</div>
            </div>
          </div>

          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search transactions..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10 bg-card text-foreground border-border placeholder:text-muted-foreground"
              />
            </div>

            <Select value={filterCategory} onValueChange={(value) => setFilterCategory(value as FilterCategory)}>
              <SelectTrigger className="w-full md:w-[200px]">
                <Filter className="mr-2 h-4 w-4" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Transactions ({counts.all})</SelectItem>
                <SelectItem value="sales">Sales Only ({counts.sales})</SelectItem>
                <SelectItem value="cash">Cash Only ({counts.cash})</SelectItem>
              </SelectContent>
            </Select>

            <Select value={sortOption} onValueChange={(value) => setSortOption(value as SortOption)}>
              <SelectTrigger className="w-full md:w-[200px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="date-desc">Date (Newest First)</SelectItem>
                <SelectItem value="date-asc">Date (Oldest First)</SelectItem>
                <SelectItem value="amount-desc">Amount (High to Low)</SelectItem>
                <SelectItem value="amount-asc">Amount (Low to High)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {isLoading && (
          <div className="text-center py-12">
            <p className="text-[hsl(var(--text-body))]">Loading transactions...</p>
          </div>
        )}

        {!isLoading && transactions.length === 0 && (
          <div className="bg-card border border-border shadow-md rounded-lg p-12 text-center">
            <Receipt className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
            <h2 className="text-h2 text-foreground mb-2">No transactions yet</h2>
            <p className="text-muted-foreground">
              Transactions will appear here as you record sales, cash movements, and dispositions
            </p>
          </div>
        )}

        {!isLoading && transactions.length > 0 && sortedTransactions.length === 0 && (
          <div className="bg-card border border-border shadow-md rounded-lg p-12 text-center">
            <Receipt className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
            <h2 className="text-h2 text-foreground mb-2">No matching transactions</h2>
            <p className="text-muted-foreground">Try adjusting your filters or search term</p>
          </div>
        )}

        {!isLoading && sortedTransactions.length > 0 && (
          <div className="bg-card border border-border shadow-md rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Show</TableHead>
                    <TableHead>Account</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedTransactions.map((tx) => {
                    const badge = getTypeBadge(tx.transaction_type);
                    return (
                      <TableRow key={tx.id}>
                        <TableCell className="whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <Calendar className="h-4 w-4 text-[hsl(var(--text-secondary))]" />
                            <span className="text-[hsl(var(--text-body))] font-medium">
                              {formatBusinessDate(businessDateOf(tx), "MM/dd/yy")}
                            </span>
                          </div>
                          <div className="text-xs text-[hsl(var(--text-secondary))]">
                            {format(new Date(tx.created_at), "h:mm a")}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Badge className={badge.className}>
                              {badge.label}
                            </Badge>
                            {tx.source === "sales" && (tx as SalesTransaction).correction_count && (tx as SalesTransaction).correction_count! > 0 && (
                              <Badge variant="outline" className="bg-yellow-100 text-yellow-800 border-yellow-300">
                                Corrected
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-[200px] text-[hsl(var(--text-body))]">
                          <div className="truncate">
                            {tx.source === "sales" ? (
                              tx.transaction_type === "show_card_sale" && (tx as SalesTransaction).show_cards
                                ? `${(tx as SalesTransaction).show_cards!.player_name} (${(tx as SalesTransaction).show_cards!.year || ""})`
                                : (tx as SalesTransaction).lots?.source || "-"
                            ) : (
                              tx.transaction_type === "transfer"
                                ? cashAccountLabel(tx as CashTransaction)
                                : tx.notes || "Manual cash entry"
                            )}
                          </div>
                          {tx.source === "sales" && (tx as SalesTransaction).gross_amount != null && (
                            <div className="text-xs text-[hsl(var(--text-secondary))]">
                              Buyer paid ${Number((tx as SalesTransaction).gross_amount).toFixed(2)} · fee $
                              {Number((tx as SalesTransaction).platform_fee || 0).toFixed(2)}
                            </div>
                          )}
                          {tx.source === "sales" && (tx as SalesTransaction).buyer_name ? (
                            <div className="text-xs text-[hsl(var(--text-secondary))] truncate">
                              Buyer: {(tx as SalesTransaction).buyer_name}
                            </div>
                          ) : tx.source === "sales" && isMissingBuyer(tx as SalesTransaction) ? (
                            <Badge variant="outline" className="mt-1 text-xs bg-amber-50 text-amber-800 border-amber-300">
                              No buyer
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell className="max-w-[150px] truncate text-[hsl(var(--text-body))]">
                          {tx.source === "sales" ? (
                            (tx as SalesTransaction).shows?.name || "-"
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className="max-w-[150px] truncate text-[hsl(var(--text-body))]">
                          {tx.source === "cash" ? cashAccountLabel(tx as CashTransaction) : "—"}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <DollarSign className="h-4 w-4 text-[hsl(var(--text-secondary))]" />
                            {getAmountDisplay(tx)}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-[200px] truncate text-[hsl(var(--text-secondary))] text-sm">
                          {tx.notes || "-"}
                        </TableCell>
                        <TableCell className="text-right">
                          {tx.source === "sales" && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-8 w-8">
                                  <MoreVertical className="h-4 w-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  onClick={() => {
                                    const salesTx = tx as SalesTransaction;
                                    setSelectedDateNotesTransaction({
                                      id: salesTx.id,
                                      date: toDateInputValue(salesTx.transaction_date || salesTx.created_at),
                                      notes: salesTx.notes,
                                      buyer: salesTx.buyer_name ?? null,
                                      channel: salesTx.sales_channel ?? null,
                                    });
                                    setDateNotesDialogOpen(true);
                                  }}
                                >
                                  Edit Sale Details
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onClick={() => {
                                    const salesTx = tx as SalesTransaction;
                                    setSelectedTransaction({
                                      id: salesTx.id,
                                      lotId: salesTx.lot_id,
                                      lotName: salesTx.lots?.source || null,
                                      showId: salesTx.show_id,
                                      showName: salesTx.shows?.name || null,
                                      revenue: salesTx.revenue,
                                    });
                                    setReassignDialogOpen(true);
                                  }}
                                >
                                  Reassign to Different Lot
                                </DropdownMenuItem>
                                {tx.transaction_type === "show_card_sale" && (
                                  <DropdownMenuItem
                                    onClick={() => {
                                      const salesTx = tx as SalesTransaction;
                                      setSelectedTransaction({
                                        id: salesTx.id,
                                        lotId: salesTx.lot_id,
                                        lotName: salesTx.lots?.source || null,
                                        showId: salesTx.show_id,
                                        showName: salesTx.shows?.name || null,
                                        revenue: salesTx.revenue,
                                      });
                                      setShowReassignDialogOpen(true);
                                    }}
                                  >
                                    Reassign to Different Show
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  onClick={() => {
                                    const salesTx = tx as SalesTransaction;
                                    setSelectedDeleteTransaction({
                                      id: salesTx.id,
                                      transactionType: salesTx.transaction_type,
                                      revenue: salesTx.revenue,
                                      showCardId: salesTx.show_card_id,
                                    });
                                    setDeleteDialogOpen(true);
                                  }}
                                  className="text-destructive focus:text-destructive"
                                >
                                  Delete Transaction
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </div>

      {selectedTransaction && (
        <>
          <LotReassignmentDialog
            open={reassignDialogOpen}
            onOpenChange={setReassignDialogOpen}
            transactionId={selectedTransaction.id}
            currentLotId={selectedTransaction.lotId}
            currentLotName={selectedTransaction.lotName}
            revenue={selectedTransaction.revenue}
          />
          <ShowReassignmentDialog
            open={showReassignDialogOpen}
            onOpenChange={setShowReassignDialogOpen}
            transactionId={selectedTransaction.id}
            currentShowId={selectedTransaction.showId}
            currentShowName={selectedTransaction.showName}
            revenue={selectedTransaction.revenue}
          />
        </>
      )}

      {selectedDateNotesTransaction && (
        <DateNotesEditDialog
          key={selectedDateNotesTransaction.id}
          open={dateNotesDialogOpen}
          onOpenChange={setDateNotesDialogOpen}
          transactionId={selectedDateNotesTransaction.id}
          currentDate={selectedDateNotesTransaction.date}
          currentNotes={selectedDateNotesTransaction.notes}
          currentBuyer={selectedDateNotesTransaction.buyer}
          salesChannel={selectedDateNotesTransaction.channel}
        />
      )}

      {selectedDeleteTransaction && (
        <DeleteTransactionDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          transactionId={selectedDeleteTransaction.id}
          transactionType={selectedDeleteTransaction.transactionType}
          revenue={selectedDeleteTransaction.revenue}
          showCardId={selectedDeleteTransaction.showCardId}
        />
      )}
    </div>
  );
}
