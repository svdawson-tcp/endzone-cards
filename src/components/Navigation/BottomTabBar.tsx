import { Home, CalendarCheck, Package, Plus, CreditCard, Calendar, DollarSign, Trash2, Receipt, TrendingUp, BookOpen, Heart, CheckSquare, BookText, Menu, Target, User, Users, Wallet, ArrowLeftRight, Landmark, HandCoins, ShoppingBag, Globe, Tag, Inbox, ListTodo, Car } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useMentorAccess } from "@/contexts/MentorAccessContext";
import { AccountSwitcher } from "@/components/AccountSwitcher";
import { useWebShopCounts } from "@/hooks/useWebsiteSettings";
import { useTodo } from "@/hooks/useTodo";

const BottomTabBar = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [goalsMenuOpen, setGoalsMenuOpen] = useState(false);
  const { isViewingAsMentor, logActivity } = useMentorAccess();
  const { data: shopCounts } = useWebShopCounts();
  const { data: todoItems = [] } = useTodo();
  const todoNow = todoItems.filter((i) => i.tier === "now").length;
  const menuBadgeTotal = todoNow + (shopCounts?.pendingOffers || 0) + (shopCounts?.ordersToShip || 0) + (shopCounts?.newSellers || 0);

  const tabs = [
    { icon: Home, label: "Home", route: "/dashboard" },
    { icon: Menu, label: "Menu", route: "/menu", isMenu: true },
    { icon: Plus, label: "Add", route: "/transactions/new", isCenter: true },
    { icon: Receipt, label: "History", route: "/transactions" },
    { icon: Target, label: "Goals", route: "/goals/business-model", isGoals: true },
  ];

  const goalMenuItems = [
    { icon: BookOpen, label: "Business Model", route: "/goals/business-model" },
    { icon: Heart, label: "Personal Goals", route: "/goals/personal" },
    { icon: TrendingUp, label: "Business Goals", route: "/goals/business" },
    { icon: CheckSquare, label: "Action Planning", route: "/goals/actions" },
  ];

  const menuItems = [
    { icon: ListTodo, label: "To Do", route: "/todo", description: "Things to log or do, and the monthly checkup", badge: todoNow },
    { icon: Package, label: "Lots", route: "/lots", description: "Manage inventory lots" },
    { icon: CreditCard, label: "Show Cards", route: "/show-cards", description: "Premium card inventory" },
    { icon: Tag, label: "Bargain Bin", route: "/bargain-bin", description: "$2–$20 value cards" },
    { icon: Calendar, label: "Shows", route: "/shows", description: "Upcoming events & shows" },
    { icon: CalendarCheck, label: "Show Planner", route: "/show-planner", description: "Checklist, posts and reminders for your table shows" },
    { icon: HandCoins, label: "Offers", route: "/offers", description: "Website offers to accept, counter or decline", badge: shopCounts?.pendingOffers || 0 },
    { icon: ShoppingBag, label: "Web Orders", route: "/web-orders", description: "Website orders to ship", badge: shopCounts?.ordersToShip || 0 },
    { icon: Inbox, label: "Sellers", route: "/sellers", description: "People who want to sell you cards (Got Cards?)", badge: shopCounts?.newSellers || 0 },
    { icon: Globe, label: "Website", route: "/website", description: "Weekly Headliner, Most Wanted list and show schedule" },
    { icon: Wallet, label: "Accounts", route: "/accounts", description: "Where your money sits" },
    { icon: Landmark, label: "Tax", route: "/tax", description: "Weekly set-aside and estimated payments" },
    { icon: Receipt, label: "Expenses", route: "/expenses", description: "What you spent, by category" },
    { icon: Car, label: "Mileage Log", route: "/trips", description: "Business drives for the tax deduction" },
    { icon: BookText, label: "Business Glossary", route: "/glossary", description: "Learn business terms" },
    { icon: User, label: "Profile", route: "/profile", description: "View your profile settings", disabled: true },
    { icon: Users, label: "Switch Account", route: "/switch-account", description: "Switch to another user account", isAccountSwitcher: true },
  ];

  const quickAddItems = [
    { 
      icon: DollarSign, 
      label: "Show Card Sale", 
      description: "Sell a premium card",
      route: "/show-cards" 
    },
    { 
      icon: Package, 
      label: "Bulk Sale", 
      description: "Sell common cards in bulk",
      route: "/transactions/bulk-sale/new" 
    },
    { 
      icon: Trash2, 
      label: "Disposition", 
      description: "Mark cards as lost/discarded",
      route: "/transactions/disposition/new" 
    },
    { 
      icon: Receipt, 
      label: "Record Expense", 
      description: "Track business expenses",
      route: "/expenses/new" 
    },
    { 
      icon: DollarSign, 
      label: "Money In / Out", 
      description: "Owner money, reimbursements, deposits",
      route: "/cash/new" 
    },
    { 
      icon: ArrowLeftRight, 
      label: "Transfer Between Accounts", 
      description: "Move money between your accounts",
      route: "/cash/transfer" 
    },
  ];

  const handleTabClick = (route: string) => {
    navigate(route);
    if (isViewingAsMentor) {
      logActivity("navigation", route);
    }
  };

  const handleQuickAddClick = (route: string) => {
    setSheetOpen(false);
    navigate(route);
    if (isViewingAsMentor) {
      logActivity("quick_add", route);
    }
  };

  const handleMenuClick = (route: string) => {
    setMenuOpen(false);
    navigate(route);
    if (isViewingAsMentor) {
      logActivity("menu_navigation", route);
    }
  };

  const handleGoalsClick = (route: string) => {
    setGoalsMenuOpen(false);
    navigate(route);
    if (isViewingAsMentor) {
      logActivity("goals_navigation", route);
    }
  };

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-50 bg-card border-t border-border pb-[env(safe-area-inset-bottom)] pt-2 md:hidden"
      aria-label="Bottom navigation"
    >
      <div className="grid grid-cols-5 items-end gap-1 max-w-7xl mx-auto px-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = location.pathname === tab.route || 
            (tab.isGoals && location.pathname.startsWith("/goals"));

          // Menu button - opens navigation drawer
          if (tab.isMenu) {
            return (
              <Sheet key="menu" open={menuOpen} onOpenChange={setMenuOpen}>
                <SheetTrigger asChild>
                  <button
                    className="flex flex-col items-center justify-center py-2 px-3 cursor-pointer rounded-lg transition-all duration-200 min-h-[44px] hover:bg-muted/50"
                    aria-label={tab.label}
                  >
                    <span className="relative">
                      <Icon className="text-muted-foreground" size={24} />
                      {menuBadgeTotal > 0 && (
                        <span
                          className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-destructive text-destructive-foreground text-[11px] font-bold leading-[18px] text-center"
                          aria-label={`${menuBadgeTotal} need attention`}
                        >
                          {menuBadgeTotal}
                        </span>
                      )}
                    </span>
                    <span className="text-xs mt-1 text-muted-foreground">
                      {tab.label}
                    </span>
                  </button>
                </SheetTrigger>
                <SheetContent side="bottom" className="bg-card rounded-t-2xl max-h-[85vh] flex flex-col">
                  <SheetHeader className="flex-shrink-0">
                    <SheetTitle className="text-card-foreground text-xl font-bold">Navigation Menu</SheetTitle>
                  </SheetHeader>
                  <div className="overflow-y-auto touch-pan-y flex-1 py-6">
                    <div className="grid gap-3">
                      {menuItems.map((item) => {
                        const ItemIcon = item.icon;
                        
                        // Special handling for AccountSwitcher
                        if (item.isAccountSwitcher) {
                          return (
                            <div key={item.route} className="p-4 rounded-lg bg-primary/5">
                              <div className="flex items-start gap-4 mb-2">
                                <div className="flex-shrink-0 w-10 h-10 rounded-full bg-primary flex items-center justify-center">
                                  <ItemIcon className="text-primary-foreground" size={20} />
                                </div>
                                <div className="flex-1">
                                  <p className="font-semibold text-card-foreground">{item.label}</p>
                                  <p className="text-sm text-card-foreground/70">{item.description}</p>
                                </div>
                              </div>
                              <div className="pl-14">
                                <AccountSwitcher />
                              </div>
                            </div>
                          );
                        }
                        
                        return (
                          <button
                            key={item.route}
                            onClick={() => handleMenuClick(item.route)}
                            disabled={item.disabled}
                            className={cn(
                              "flex items-start gap-4 p-4 rounded-lg bg-primary/5 hover:bg-primary/10 transition-colors text-left min-h-[60px]",
                              item.disabled && "opacity-50 cursor-not-allowed"
                            )}
                          >
                            <div className="flex-shrink-0 w-10 h-10 rounded-full bg-primary flex items-center justify-center">
                              <ItemIcon className="text-primary-foreground" size={20} />
                            </div>
                            <div className="flex-1">
                              <p className="font-semibold text-card-foreground">{item.label}</p>
                              <p className="text-sm text-card-foreground/70">{item.description}</p>
                            </div>
                            {!!item.badge && (
                              <Badge variant="destructive" className="self-center">{item.badge}</Badge>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </SheetContent>
              </Sheet>
            );
          }

          // Goals button - opens goals submenu
          if (tab.isGoals) {
            return (
              <Sheet key="goals" open={goalsMenuOpen} onOpenChange={setGoalsMenuOpen}>
                <SheetTrigger asChild>
                  <button
                    className={cn(
                      "flex flex-col items-center justify-center py-2 px-3 cursor-pointer rounded-lg transition-all duration-200 min-h-[44px]",
                      isActive ? "bg-accent/10" : "hover:bg-muted/50"
                    )}
                    aria-label={tab.label}
                  >
                    <Icon
                      className={cn(
                        "transition-colors",
                        isActive ? "text-accent" : "text-muted-foreground"
                      )}
                      size={24}
                    />
                    <span
                      className={cn(
                        "text-xs mt-1 transition-colors",
                        isActive ? "text-accent font-semibold" : "text-muted-foreground"
                      )}
                    >
                      {tab.label}
                    </span>
                  </button>
                </SheetTrigger>
                <SheetContent side="bottom" className="bg-card rounded-t-2xl max-h-[85vh] flex flex-col">
                  <SheetHeader className="flex-shrink-0">
                    <SheetTitle className="text-card-foreground text-xl font-bold">Goals</SheetTitle>
                  </SheetHeader>
                  <div className="overflow-y-auto touch-pan-y flex-1 py-6">
                    <div className="grid gap-3">
                      {goalMenuItems.map((item) => {
                        const ItemIcon = item.icon;
                        return (
                          <button
                            key={item.route}
                            onClick={() => handleGoalsClick(item.route)}
                            className="flex items-center gap-4 p-4 rounded-lg bg-primary/5 hover:bg-primary/10 transition-colors text-left min-h-[60px]"
                          >
                            <div className="flex-shrink-0 w-10 h-10 rounded-full bg-primary flex items-center justify-center">
                              <ItemIcon className="text-primary-foreground" size={20} />
                            </div>
                            <div className="flex-1">
                              <p className="font-semibold text-card-foreground">{item.label}</p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </SheetContent>
              </Sheet>
            );
          }

          // Center Quick Add button
          if (tab.isCenter) {
            return (
              <Sheet key={tab.route} open={sheetOpen} onOpenChange={setSheetOpen}>
                <SheetTrigger asChild>
                  <button
                    className="flex flex-col items-center justify-center -translate-y-4 cursor-pointer"
                    aria-label={tab.label}
                  >
                    <div className="bg-primary hover:bg-primary/90 rounded-full w-14 h-14 flex items-center justify-center shadow-lg transition-all duration-200 active:scale-95">
                      <Icon className="text-white" size={28} />
                    </div>
                  </button>
                </SheetTrigger>
                <SheetContent side="bottom" className="bg-card rounded-t-2xl max-h-[85vh] flex flex-col">
                  <SheetHeader className="flex-shrink-0">
                    <SheetTitle className="text-card-foreground text-xl font-bold">Quick Add</SheetTitle>
                  </SheetHeader>
                  <div className="overflow-y-auto touch-pan-y flex-1 py-6">
                    <div className="grid gap-3">
                      {quickAddItems.map((item) => {
                      const ItemIcon = item.icon;
                      return (
                        <button
                          key={item.route}
                          onClick={() => handleQuickAddClick(item.route)}
                          className="flex items-start gap-4 p-4 rounded-lg bg-primary/5 hover:bg-primary/10 transition-colors text-left min-h-[60px]"
                        >
                          <div className="flex-shrink-0 w-10 h-10 rounded-full bg-primary flex items-center justify-center">
                            <ItemIcon className="text-primary-foreground" size={20} />
                          </div>
                          <div className="flex-1">
                            <p className="font-semibold text-card-foreground">{item.label}</p>
                            <p className="text-sm text-card-foreground/70">{item.description}</p>
                          </div>
                        </button>
                      );
                    })}
                    </div>
                  </div>
                </SheetContent>
              </Sheet>
            );
          }

          // Regular navigation buttons
          return (
            <button
              key={tab.route}
              onClick={() => handleTabClick(tab.route)}
              className={cn(
                "flex flex-col items-center justify-center py-2 px-3 cursor-pointer rounded-lg transition-all duration-200 min-h-[44px]",
                isActive
                  ? "bg-accent/10"
                  : "hover:bg-muted/50"
              )}
              aria-label={tab.label}
              aria-current={isActive ? "page" : undefined}
            >
              <Icon
                className={cn(
                  "transition-colors",
                  isActive
                    ? "text-accent"
                    : "text-muted-foreground"
                )}
                size={24}
              />
              <span
                className={cn(
                  "text-xs mt-1 transition-colors",
                  isActive
                    ? "text-accent font-semibold"
                    : "text-muted-foreground"
                )}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export default BottomTabBar;
