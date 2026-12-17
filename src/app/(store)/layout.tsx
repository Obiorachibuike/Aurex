import { ChatWidget } from "@/components/store/chat-widget";
import { Footer } from "@/components/store/footer";
import { Header } from "@/components/store/header";
import { getStorefrontMoney } from "@/services/display-money";
import { getSetting } from "@/services/settings";

// Every storefront page shows the visitor's own cart and account state, so nothing here is statically cached.
export const dynamic = "force-dynamic";

export default async function StoreLayout({ children }: { children: React.ReactNode }) {
  const [display, store] = await Promise.all([getStorefrontMoney(), getSetting("store")]);
  return (
    <>
      <Header logoUrl={store.logoUrl} />
      <main id="main" tabIndex={-1} className="outline-none">
        {children}
      </main>
      <Footer />
      <ChatWidget display={display} />
    </>
  );
}
