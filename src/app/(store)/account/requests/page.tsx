import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { listMyProductRequests } from "@/services/product-requests";

export const metadata: Metadata = { title: "My product requests", robots: { index: false } };

export default async function MyProductRequestsPage() {
  const user = await requireUser("/account/requests");
  const requests = await listMyProductRequests(user.id);
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Product requests</h1><p className="mt-1 text-sm text-muted">Items you asked AVALON to source, from review through listing and fulfilment.</p></div>
        <Link href="/request-product" className="btn btn-gold btn-sm">New request</Link>
      </div>
      <div className="mt-6 space-y-4">
        {requests.map(({ request, productName, productSlug, orderNumber }) => (
          <article key={request.id} className="panel p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-mono text-xs text-faint">{request.requestNumber}</p>
                <h2 className="mt-1 font-semibold">{request.productName} × {request.quantity}</h2>
                <p className="mt-1 text-xs text-faint">Submitted {formatDate(request.createdAt)}</p>
              </div>
              <span className="badge badge-gold">{request.status.replace(/_/g, " ")}</span>
            </div>
            {request.description ? <p className="mt-3 text-sm text-muted">{request.description}</p> : null}
            <div className="mt-3 flex flex-wrap gap-3 text-sm">
              {productName && productSlug ? <Link className="link" href={`/products/${productSlug}`}>View listed product: {productName}</Link> : null}
              {orderNumber ? <Link className="link" href={`/account/orders`}>Order {orderNumber}</Link> : null}
              {request.expectedAt ? <span className="text-muted">Expected {formatDate(request.expectedAt)}</span> : null}
            </div>
          </article>
        ))}
        {!requests.length ? <p className="panel p-6 text-sm text-muted">You have not requested a product yet. <Link href="/request-product" className="link">Ask us to source one</Link>.</p> : null}
      </div>
    </div>
  );
}
