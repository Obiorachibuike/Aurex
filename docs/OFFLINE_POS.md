# Offline POS

How the till keeps trading when the internet goes down, and exactly what happens when it comes back.

| Part of the system | Where |
| --- | --- |
| Register UI | `src/components/admin/pos-offline-register.tsx` |
| Device storage (IndexedDB) | `src/lib/pos/offline-db.ts` |
| Queue maths, retry schedule, failure rules | `src/lib/pos/offline-queue.ts` |
| Server-side sync | `src/services/pos-offline.ts` → `POST /api/pos/sync` |
| Catalogue the device caches | `GET /api/pos/catalog` |
| Cash drawer (shifts) | `src/services/pos-shifts.ts` → `/admin/shifts` |
| Tests | `tests/unit/pos-offline-client.test.ts`, `tests/integration/erp-pos-offline.test.ts` |

## What works with no connection

Once a till has connected at least once, it holds a copy of the active catalogue in IndexedDB
(`GET /api/pos/catalog`, up to 2,000 variants, with a content revision so an unchanged catalogue is
not re-downloaded). With that cache the cashier can:

- search products by name, SKU, brand or **barcode** (a hardware scanner works — the barcode field
  takes the scanned value on Enter);
- build a basket, apply a discount if their role allows it, take **cash** and see the change due;
- complete the sale. It is written to the device immediately and survives closing the tab,
  restarting the browser or a power cut;
- print a receipt carrying a local reference of the form `OFF-260304-0007`.

That reference is deliberately **not** an AVALON order number. The real order number only exists once
the server has accepted the sale. Until then the queue row reads *Awaiting sync* and the on-screen
receipt says the VAT split is calculated when it posts.

Cash is the only offline tender. Card and transfer payments need a gateway to verify them, and an
unverified payment is never recorded as successful — those sales belong on the online register above
the offline panel.

## What happens on reconnect

The queue is posted to `POST /api/pos/sync` in batches of up to 25 sales, automatically when the
browser reports a connection and manually via **Sync now**. Retries back off exponentially —
2 s, 4 s, 8 s … capped at 2 minutes (`nextBackoffMs`).

Every sale carries an `idempotencyKey` (a UUID minted once, on the device, when the cashier completes
the sale). The server has a unique constraint on `offline_transactions.idempotency_key` and on
`orders.pos_idempotency_key`, so a retry, a duplicated request or a response the device never
received can never produce a second order or a second stock deduction. A replayed sale comes back as
`DUPLICATE` with the original receipt attached.

The server does not trust the device. On every sync it:

1. re-checks that the session is active and holds `pos.checkout`;
2. re-prices each line from the live catalogue and recomputes tax;
3. re-checks stock and fails the line with `INSUFFICIENT_STOCK` if it is not there;
4. creates the order, deducts stock, records the cash payment, posts the balanced journal entry and
   adds the sale to the cashier's open drawer.

## Conflicts and failures

| Outcome | Meaning | What the device does |
| --- | --- | --- |
| `SYNCED` | Accepted. Order number returned. | Marked *Posted* with the order number |
| `DUPLICATE` | This key was already accepted earlier. | Marked *Posted* — no second order, no second deduction |
| `CONFLICT` | Recorded at what the customer actually paid, but the price or availability drifted from the device cache. Per-line warnings are returned. | Marked *Posted* and the warnings are shown verbatim for review |
| `FAILED` (retryable) | Transient: server error, rate limit, stock temporarily unavailable. Server keeps the row `PENDING`. | Stays queued, retries on the backoff schedule |
| `FAILED` (final) | The server rejected the sale — unknown or inactive product, invalid payload. | Stays queued as *Needs review*. Never silently discarded or rewritten |
| HTTP 401 | Session expired. | Automatic sync **pauses**; the queue is kept and resumes after the cashier signs in again |
| HTTP 403 | The role cannot complete POS sales. | Stops retrying and says so |

Nothing is dropped on failure, and nothing is quietly edited to make a sale fit. A rejected sale
stays on the device with its original key until a human retries or abandons it — abandoning requires
an explicit confirmation.

The cash figure shown as *unposted cash* includes rejected sales on purpose: the drawer is still
holding that money and the goods may already have left the counter.

## Cash drawer

Shifts live at `/admin/shifts` (`pos.shift` permission) and are independent of connectivity:

- opening cash is recorded at open;
- expected cash = opening + cash sales − cash refunds + pay-ins − pay-outs, taken from
  `pos_cash_movements`;
- an offline sale that syncs into an open shift is added to that shift automatically
  (`recordSaleCashMovement`);
- at close the counted cash is recorded and the **discrepancy** is `actual − expected`;
- closing twice, or moving cash with no open shift, is refused with `POS_SHIFT_NOT_OPEN`.

## Operating notes

- **First use needs one online visit** to cache the catalogue. After that the device is self-sufficient.
- **Clearing browser data clears the queue.** Sync before wiping a device, or export the pending list
  from the queue table first.
- **One till, one identity.** The device key is generated once and stored on the device; it is what
  lets the server recognise a replayed batch. Copying a browser profile copies the identity.
- **Monitoring.** `/admin/pos` shows the cross-device queue summary (posted, waiting, flagged) and
  `getOfflineQueueSummary()` exposes the same counts per status for the oldest pending transaction.
- A browser without IndexedDB (private-mode restrictions, some embedded webviews) shows a clear
  message that offline capture is unavailable rather than pretending sales are being saved.
