import { useEffect } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import Auth from "./pages/Auth";
import AuthRedirect from "./components/AuthRedirect";
import Dashboard from "./pages/Dashboard";
import TransactionEntry from "./pages/TransactionEntry";
import TransactionHistory from "./pages/TransactionHistory";
import ShowCardSale from "./pages/transactions/ShowCardSale";
import BulkSale from "./pages/transactions/BulkSale";
import Disposition from "./pages/transactions/Disposition";
import CreateExpense from "./pages/expenses/CreateExpense";
import Expenses from "./pages/Expenses";
import ManualCashTransaction from "./pages/ManualCashTransaction";
import Accounts from "./pages/Accounts";
import Tax from "./pages/Tax";
import AccountStatement from "./pages/AccountStatement";
import MoneySetup from "./pages/MoneySetup";
import CashTransfer from "./pages/CashTransfer";
import CreateShowCard from "./pages/CreateShowCard";
import CreateShow from "./pages/CreateShow";
import CreateLot from "./pages/CreateLot";
import Shows from "./pages/Shows";
import ShowDetail from "./pages/ShowDetail";
import Lots from "./pages/Lots";
import LotDetail from "./pages/LotDetail";
import ShowCards from "./pages/ShowCards";
import ShowCardDetail from "./pages/ShowCardDetail";
import NotFound from "./pages/NotFound";
import ProtectedRoute from "./components/ProtectedRoute";
import AuthenticatedLayout from "./components/Layout/AuthenticatedLayout";
import BusinessModel from "./pages/goals/BusinessModel";
import PersonalGoals from "./pages/goals/PersonalGoals";
import BusinessGoals from "./pages/goals/BusinessGoals";
import ActionPlanning from "./pages/goals/ActionPlanning";
import Glossary from "./pages/Glossary";
import Offers from "./pages/Offers";
import Todo from "./pages/Todo";
import Checkup from "./pages/Checkup";
import Trips from "./pages/Trips";
import ShowPlanner from "./pages/ShowPlanner";
import ShowPlan from "./pages/ShowPlan";
import Sellers from "./pages/Sellers";
import WebOrders from "./pages/WebOrders";
import WebsiteLists from "./pages/WebsiteLists";
import { MentorAccessProvider } from "./contexts/MentorAccessContext";
import { NudgeProvider } from "./components/nudges/NudgeProvider";

const queryClient = new QueryClient();

const ScrollToTop = () => {
  const location = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return null;
};

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <MentorAccessProvider>
          <ScrollToTop />
          <NudgeProvider>
          <Routes>
          <Route path="/" element={<AuthRedirect />} />
          <Route path="/auth" element={<Auth />} />
          <Route path="/dashboard" element={<ProtectedRoute><AuthenticatedLayout><Dashboard /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/transactions" element={<ProtectedRoute><AuthenticatedLayout><TransactionHistory /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/transactions/new" element={<ProtectedRoute><AuthenticatedLayout><TransactionEntry /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/transactions/show-card-sale/:id" element={<ProtectedRoute><AuthenticatedLayout><ShowCardSale /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/transactions/bulk-sale/new" element={<ProtectedRoute><AuthenticatedLayout><BulkSale /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/transactions/disposition/new" element={<ProtectedRoute><AuthenticatedLayout><Disposition /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/expenses/new" element={<ProtectedRoute><AuthenticatedLayout><CreateExpense /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/expenses" element={<ProtectedRoute><AuthenticatedLayout><Expenses /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/cash/new" element={<ProtectedRoute><AuthenticatedLayout><ManualCashTransaction /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/cash/transfer" element={<ProtectedRoute><AuthenticatedLayout><CashTransfer /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/accounts" element={<ProtectedRoute><AuthenticatedLayout><Accounts /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/accounts/setup" element={<ProtectedRoute><AuthenticatedLayout><MoneySetup /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/accounts/:id" element={<ProtectedRoute><AuthenticatedLayout><AccountStatement /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/tax" element={<ProtectedRoute><AuthenticatedLayout><Tax /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/show-cards/new" element={<ProtectedRoute><AuthenticatedLayout><CreateShowCard /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/show-cards/:id" element={<ProtectedRoute><AuthenticatedLayout><ShowCardDetail /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/show-cards" element={<ProtectedRoute><AuthenticatedLayout><ShowCards /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/bargain-bin" element={<ProtectedRoute><AuthenticatedLayout><ShowCards bin key="bin" /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/shows/new" element={<ProtectedRoute><AuthenticatedLayout><CreateShow /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/shows/:id" element={<ProtectedRoute><AuthenticatedLayout><ShowDetail /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/shows" element={<ProtectedRoute><AuthenticatedLayout><Shows /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/lots" element={<ProtectedRoute><AuthenticatedLayout><Lots /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/lots/:id" element={<ProtectedRoute><AuthenticatedLayout><LotDetail /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/lots/new" element={<ProtectedRoute><AuthenticatedLayout><CreateLot /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/shows/:id/edit" element={<ProtectedRoute><AuthenticatedLayout><CreateShow /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/lots/:id/edit" element={<ProtectedRoute><AuthenticatedLayout><CreateLot /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/show-cards/:id/edit" element={<ProtectedRoute><AuthenticatedLayout><CreateShowCard /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/goals/business-model" element={<ProtectedRoute><AuthenticatedLayout><BusinessModel /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/goals/personal" element={<ProtectedRoute><AuthenticatedLayout><PersonalGoals /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/goals/business" element={<ProtectedRoute><AuthenticatedLayout><BusinessGoals /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/goals/actions" element={<ProtectedRoute><AuthenticatedLayout><ActionPlanning /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/glossary" element={<ProtectedRoute><AuthenticatedLayout><Glossary /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/todo" element={<ProtectedRoute><AuthenticatedLayout><Todo /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/checkup/:period" element={<ProtectedRoute><AuthenticatedLayout><Checkup /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/show-planner" element={<ProtectedRoute><AuthenticatedLayout><ShowPlanner /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/show-planner/:showId" element={<ProtectedRoute><AuthenticatedLayout><ShowPlan /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/trips" element={<ProtectedRoute><AuthenticatedLayout><Trips /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/offers" element={<ProtectedRoute><AuthenticatedLayout><Offers /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/sellers" element={<ProtectedRoute><AuthenticatedLayout><Sellers /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/web-orders" element={<ProtectedRoute><AuthenticatedLayout><WebOrders /></AuthenticatedLayout></ProtectedRoute>} />
          <Route path="/website" element={<ProtectedRoute><AuthenticatedLayout><WebsiteLists /></AuthenticatedLayout></ProtectedRoute>} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
          </Routes>
          </NudgeProvider>
        </MentorAccessProvider>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
