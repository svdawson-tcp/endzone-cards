import { Home, CalendarCheck, Package, Plus, CreditCard, Calendar, DollarSign, Trash2, ChevronDown, Receipt, TrendingUp, BookOpen, Heart, CheckSquare, BookText, Target, Wallet, ArrowLeftRight, Landmark, HandCoins, ShoppingBag, Globe, Tag, Inbox, ListTodo, Car } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useState } from "react";
import { cn } from "@/lib/utils";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { useWebShopCounts } from "@/hooks/useWebsiteSettings";
import { useTodo } from "@/hooks/useTodo";
import { Badge } from "@/components/ui/badge";

const DesktopSidebar = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [transactionsOpen, setTransactionsOpen] = useState(true);
  const [goalsOpen, setGoalsOpen] = useState(true);
  const { isViewingAsMentor, logActivity } = useMentorAccess();
  const { data: shopCounts } = useWebShopCounts();
  const { data: todoItems = [] } = useTodo();
  const todoNow = todoItems.filter((i) => i.tier === "now").length;

  const navItems = [
    { icon: Home, label: "Dashboard", route: "/dashboard" },
    { icon: ListTodo, label: "To Do", route: "/todo", badge: todoNow },
    { icon: Package, label: "Lots", route: "/lots" },
    { icon: CreditCard, label: "Show Cards", route: "/show-cards" },
    { icon: Tag, label: "Bargain Bin", route: "/bargain-bin" },
    { icon: Calendar, label: "Shows", route: "/shows" },
    { icon: CalendarCheck, label: "Show Planner", route: "/show-planner" },
    { icon: HandCoins, label: "Offers", route: "/offers", badge: shopCounts?.pendingOffers || 0 },
    { icon: ShoppingBag, label: "Web Orders", route: "/web-orders", badge: shopCounts?.ordersToShip || 0 },
    { icon: Inbox, label: "Sellers", route: "/sellers", badge: shopCounts?.newSellers || 0 },
    { icon: Globe, label: "Website", route: "/website" },
    { icon: Wallet, label: "Accounts", route: "/accounts" },
    { icon: Landmark, label: "Tax", route: "/tax" },
    { icon: Receipt, label: "Expenses", route: "/expenses" },
    { icon: Car, label: "Mileage Log", route: "/trips" },
    { icon: Receipt, label: "Transaction History", route: "/transactions" },
  ];

  const transactionItems = [
    { icon: DollarSign, label: "Show Card Sale", route: "/show-cards", description: "Select card to sell" },
    { icon: Package, label: "Bulk Sale", route: "/transactions/bulk-sale/new" },
    { icon: Trash2, label: "Disposition", route: "/transactions/disposition/new" },
    { icon: Receipt, label: "Record Expense", route: "/expenses/new", description: "Track business expenses" },
    { icon: DollarSign, label: "Money In / Out", route: "/cash/new" },
    { icon: ArrowLeftRight, label: "Transfer Between Accounts", route: "/cash/transfer" },
  ];

  const goalItems = [
    { icon: BookOpen, label: "Business Model", route: "/goals/business-model" },
    { icon: Heart, label: "Personal Goals", route: "/goals/personal" },
    { icon: TrendingUp, label: "Business Goals", route: "/goals/business" },
    { icon: CheckSquare, label: "Action Planning", route: "/goals/actions" },
  ];

  const handleNavClick = (route: string) => {
    navigate(route);
    if (isViewingAsMentor) {
      logActivity("navigation", route);
    }
  };

  return (
    <aside className="hidden md:flex md:flex-col w-60 h-full bg-[hsl(var(--nav-bg))] border-r border-[hsl(var(--border-strong))]">
      <div className="flex flex-col h-full">
        {/* Scrollable Navigation Content */}
        <div className="flex-1 overflow-y-auto">
          <nav className="px-3 py-4">
        <div className="flex flex-col gap-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = location.pathname === item.route;

            return (
              <button
                key={item.route}
                onClick={() => handleNavClick(item.route)}
                className={cn(
                  "flex items-center gap-3 px-4 py-3 rounded-lg cursor-pointer transition-all",
                  isActive
                    ? "bg-[hsl(var(--nav-active-bg))] text-[hsl(var(--nav-active-text))] border-l-4 border-[hsl(var(--nav-active-indicator))]"
                    : "text-[hsl(var(--nav-text))] hover:bg-[hsl(var(--nav-hover-bg))] hover:text-[hsl(var(--nav-hover-text))]"
                )}
              >
                <Icon
                  size={24}
                  className={isActive ? "text-[hsl(var(--nav-active-text))]" : "text-[hsl(var(--nav-icon))]"}
                />
                <span className="text-sm font-medium">{item.label}</span>
                {!!item.badge && (
                  <Badge variant="destructive" className="ml-auto">{item.badge}</Badge>
                )}
              </button>
            );
          })}

          {/* Transactions Section */}
          <Collapsible open={transactionsOpen} onOpenChange={setTransactionsOpen} className="mt-4">
            <CollapsibleTrigger className="flex items-center justify-between w-full px-4 py-2 rounded-lg hover:bg-[hsl(var(--nav-hover-bg))] transition-all group">
              <div className="flex items-center gap-3">
                <Plus size={24} className="text-[hsl(var(--nav-icon))]" />
                <span className="text-sm font-semibold text-[hsl(var(--nav-text))]">Quick Add</span>
              </div>
              <ChevronDown 
                size={16} 
                className={cn(
                  "text-[hsl(var(--nav-icon))] transition-transform",
                  transactionsOpen && "rotate-180"
                )}
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1">
              <div className="flex flex-col gap-1 pl-4">
                {transactionItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = location.pathname === item.route;

                  return (
                    <button
                      key={item.route}
                      onClick={() => handleNavClick(item.route)}
                      className={cn(
                        "flex items-center gap-3 px-4 py-2.5 rounded-lg cursor-pointer transition-all text-sm",
                        isActive
                          ? "bg-[hsl(var(--nav-active-bg))] text-[hsl(var(--nav-active-text))] font-medium border-l-4 border-[hsl(var(--nav-active-indicator))]"
                          : "text-[hsl(var(--nav-text))] hover:bg-[hsl(var(--nav-hover-bg))] hover:text-[hsl(var(--nav-hover-text))]"
                      )}
                    >
                      <Icon size={18} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>

          {/* Goals Section - Collapsible */}
          <Collapsible open={goalsOpen} onOpenChange={setGoalsOpen} className="mt-4">
            <CollapsibleTrigger className="flex items-center justify-between w-full px-4 py-2 rounded-lg hover:bg-[hsl(var(--nav-hover-bg))] transition-all group">
              <div className="flex items-center gap-3">
                <Target size={24} className="text-[hsl(var(--nav-icon))]" />
                <span className="text-sm font-semibold text-[hsl(var(--nav-text))]">Goals</span>
              </div>
              <ChevronDown 
                size={16} 
                className={cn(
                  "text-[hsl(var(--nav-icon))] transition-transform",
                  goalsOpen && "rotate-180"
                )}
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1">
              <div className="flex flex-col gap-1 pl-4">
                {goalItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = location.pathname === item.route;

                  return (
                    <button
                      key={item.route}
                      onClick={() => handleNavClick(item.route)}
                      className={cn(
                        "flex items-center gap-3 px-4 py-2.5 rounded-lg cursor-pointer transition-all text-sm",
                        isActive
                          ? "bg-[hsl(var(--nav-active-bg))] text-[hsl(var(--nav-active-text))] font-medium border-l-4 border-[hsl(var(--nav-active-indicator))]"
                          : "text-[hsl(var(--nav-text))] hover:bg-[hsl(var(--nav-hover-bg))] hover:text-[hsl(var(--nav-hover-text))]"
                      )}
                    >
                      <Icon size={18} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>

          {/* Business Glossary - Separate Item */}
          <button
            onClick={() => handleNavClick("/glossary")}
            className={cn(
              "flex items-center gap-3 px-4 py-3 rounded-lg cursor-pointer transition-all w-full mt-4",
              location.pathname === "/glossary"
                ? "bg-[hsl(var(--nav-active-bg))] text-[hsl(var(--nav-active-text))] border-l-4 border-[hsl(var(--nav-active-indicator))]"
                : "text-[hsl(var(--nav-text))] hover:bg-[hsl(var(--nav-hover-bg))] hover:text-[hsl(var(--nav-hover-text))]"
            )}
          >
            <BookText
              size={24}
              className={location.pathname === "/glossary" ? "text-[hsl(var(--nav-active-text))]" : "text-[hsl(var(--nav-icon))]"}
            />
            <span className="text-sm font-medium">Business Glossary</span>
          </button>
        </div>
      </nav>
        </div>
      </div>
    </aside>
  );
};

export default DesktopSidebar;
