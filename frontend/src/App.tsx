import { AnimatePresence, motion } from "motion/react";

import { Announcement, AppFooter, Footer, Nav } from "./components/Chrome";
import { DirectoryProvider } from "./lib/directory";
import { useRoute } from "./lib/router";
import { warmUp } from "./lib/warmUp";
import { useEffect } from "react";
import { useWallet } from "./lib/wallet";
import { AuditPage } from "./pages/Audit";
import { DemoPage } from "./pages/Demo";
import { DeskPage } from "./pages/Desk";
import { InvoicePage } from "./pages/Invoice";
import { JoinPage } from "./pages/Join";
import { StartPage } from "./pages/Start";
import { HomePage } from "./pages/Home";
import { GetPaidPage } from "./pages/GetPaid";
import { AccountsPage } from "./pages/Accounts";
import { PaymentNotices } from "./components/PaymentNotices";
import { PayPage } from "./pages/Pay";
import { CheckoutPage } from "./pages/Checkout";
import { DocsPage } from "./pages/Docs";
import { SettingsPage } from "./pages/Settings";
import { SuppliersPage } from "./pages/Suppliers";
import { TeamPage } from "./pages/Team";
import { TreasuryPage } from "./pages/Treasury";
import { VerifyPage } from "./pages/Verify";
import { Landing } from "./pages/Landing";
import { NewInvoicePage } from "./pages/NewInvoice";
import { NewBatchPage } from "./pages/NewBatch";

export function App() {
  const route = useRoute();
  const wallet = useWallet();
  const { path, query } = route;
  useEffect(() => warmUp(path.startsWith("/desk") || path.startsWith("/pay/") || path === "/checkout" || path === "/start"), [path]);

  let page: React.ReactNode;
  const pay = /^\/pay\/([\w-]+)$/.exec(path);
  const inv = /^\/desk\/invoice\/([\w-]+)$/.exec(path);
  if (path === "/") page = <Landing />;
  else if (path === "/demo") page = <DemoPage />;
  else if (path === "/start") page = <StartPage wallet={wallet.wallet} business={query.get("plan") === "business"} />;
  else if (path.startsWith("/join/")) page = <JoinPage wallet={path.slice(6)} me={wallet.wallet} />;
  else if (path === "/desk") page = <HomePage wallet={wallet.wallet} />;
  else if (path === "/desk/payments") page = <DeskPage wallet={wallet.wallet} />;
  else if (path === "/desk/receive") page = <GetPaidPage />;
  else if (path === "/desk/accounts") page = <AccountsPage wallet={wallet.wallet} />;
  else if (pay) page = <PayPage id={pay[1]} wallet={wallet.wallet} />;
  else if (path === "/docs") page = <DocsPage />;
  else if (path === "/checkout") page = <CheckoutPage query={query} wallet={wallet.wallet} />;
  else if (path === "/desk/suppliers") page = <SuppliersPage wallet={wallet.wallet} />;
  else if (path === "/desk/settings") page = <SettingsPage wallet={wallet.wallet} />;
  else if (path === "/desk/team") page = <TeamPage wallet={wallet.wallet} />;
  else if (path === "/desk/new") page = <NewInvoicePage query={query} />;
  else if (path === "/desk/batch") page = <NewBatchPage query={query} wallet={wallet.wallet} />;
  else if (inv) page = <InvoicePage id={inv[1]} wallet={wallet.wallet} />;
  else if (path === "/treasury") page = <TreasuryPage />;
  else if (path === "/verify") page = <VerifyPage query={query} />;
  else if (path === "/audit") page = <AuditPage query={query} />;
  else page = <Landing />;

  return (
    <DirectoryProvider>
      {path === "/" && <Announcement />}
      <Nav path={path} wallet={wallet} />
      <main>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={path.split("/").slice(0, 3).join("/")} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
            {page}
          </motion.div>
        </AnimatePresence>
      </main>
      {path.startsWith("/desk") && <PaymentNotices />}
      {path === "/" ? <Footer /> : <AppFooter />}
    </DirectoryProvider>
  );
}
