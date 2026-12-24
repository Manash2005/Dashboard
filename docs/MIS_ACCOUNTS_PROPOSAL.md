# MIS and Accounts: what changes, and what to decide

Branch: `feat/user-specific`. Written 22 Dec 2026 against Akshmala's production data (read only).

## 0. Decided and built (supersedes sections 3 and 4 where they differ)

- **Pages:** Dashboard, MIS, Accounting, Transactions, Connections. The MIS replaces Analytics
  (`/analytics` redirects to `/mis`). There is no cash-basis "Accounts" page and no opening balances.
- **Accounting page:** company expenses (Operating Expenses by option and sub-category), other money
  out (stock purchases, assets, GST paid, drawings, loan repayment, income tax, capital put in), the
  To pay list with Mark paid, money spent on stock by month, and net cash flow by month.
- **No GST fields** on expenses. The amount entered is the cost. GST paid to the government is a
  Money movement option, outside the MIS. GST collected on sales still comes off Net Revenue.
- **Fixed groups and options; founders add sub-categories only.** The MIS adds up by option.
- **Existing data is not changed (23 Dec 2026).** The migration writes nothing to lines or orders
  already in the database. Lines in older categories count as "Older categories (to confirm)" under
  Operating Expenses until the founder edits each one on Transactions → To move and picks its new
  home. No suggestions are written for them.
- **Channels:** tag "offline sales" or source quick_sale → Offline, checked first; tag b2b
  (astrologer orders) → B2B; tag amazon → Amazon; everything else, including untagged draft orders →
  Online, for orders synced from now on; orders already synced keep their channel.
- **Stock purchase (23 Dec 2026, simplified):** the form takes the supplier, invoice no, date, invoice
  total, GST on the invoice, Claim GST credit, Paid / To pay and the account. Claimed GST is saved as a
  GST paid line; the rest is the stock purchase. No product lines, shared charges or landed-cost
  working: cost of goods comes from Shopify's cost per item, kept as first read on each order. The
  Accounting page shows money spent on stock by month; stock left in Shopify is not shown or synced.
- **Charts:** MIS and Accounting cards show a chart first (the Dashboard's kit) and the figures under
  Show table.
- **Sales by product (24 Dec 2026):** the Shopify sync also reads each order's products (price,
  discounts and GST per line) and the MIS shows net revenue, cost of goods and margin per product,
  for kept orders and the channel in view. A product with no Shopify cost shows no margin (Landing
  Cost incomplete). Orders synced before this have no product details until they are synced again;
  the card says how much net revenue is not split by product.
- **Orders (24 Dec 2026):** an MIS card with kept, cancelled and returned/RTO orders; Show table
  lists every order in the period (products, net revenue, cost, margin), with cancelled and
  returned orders marked "not counted". On phones each order is a small card. Migration
  20261224000200 adds only a read function and a metric; it changes no rows.
- **More order detail (24 Dec 2026):** MIS cards for COD vs prepaid (cancel and return rates),
  couriers (RTO rate), new vs returning customers, shipping charged vs cost, ad sources (from the
  checkout's utm fields), discount codes and refunds; a return rate per product; the orders table
  gains customer, courier, ad source, code, refunded and shipping charged; Accounting gains a GST
  card (collected by type, GST paid as credit, payable estimate). Migration 20261224000300 adds
  three tables the sync fills and read-only metrics; it changes no existing rows. Orders get the
  new details when they are synced again. Partial refunds are shown but not yet taken off net
  revenue: that would change the MIS definition, so it waits for the founder's decision.
- **Orders by state (24 Dec 2026):** net revenue and RTO rate per shipping state, and the pincodes
  with returns (migration 20261224000400).
- **Full history and conversion (24 Dec 2026):** read_all_orders was granted, so the sync reads
  orders back to the store's first (Feb 2026). With read_reports the sync also reads online store
  sessions per day; the MIS card "Store visits and conversion" shows storefront orders ÷ sessions
  (migration 20261224000600). Shopify's own completed-checkout rate is shown beside it: it misses
  orders placed through a checkout app such as Razorpay Magic Checkout.
- **Payment fees and abandoned carts** show "Not available" until the Razorpay connector is built.
- **Decision signals** are deferred.
- **Deploy order:** the migration is additive and keeps the old P&L, so the live site keeps working
  with it applied. Apply it to production first, then deploy the code.

## 1. The founder's questions, answered

**Offline event costs (stall rent, travel, lunch): where do they go, and are they variable?**

All three are **direct costs of the Offline channel**. They are not cost of goods sold (they buy no stock)
and not overheads (the company would not pay them if it skipped the event).

- They vary with the **number of events**, not with the number of units sold. Accountants call this a
  discretionary or event-driven cost, not a per-unit variable cost.
- They sit **above EBITDA**, in Marketing & Customer Acquisition, under the option *Offline events*,
  tagged to the Offline channel and to the event's name.
- That tag is what keeps **offline CAC separate from online CAC**:
  - Online CAC = online ads and content / new online customers
  - Offline cost per order = offline event costs / offline orders
- Travel or food that is **not** for an event (a sourcing trip, a CA meeting) is an overhead:
  *Office & admin*.

**Is "Growth Cost" / "Running Cost" right?** No: they are informal. Proposed standard names:

| Founder's word | Standard name | Subtotal after it |
|---|---|---|
| Net Sales | Net Revenue | |
| Landing Cost | Cost of Goods Sold (landed cost) | Gross Profit |
| Selling Cost | Fulfilment & Selling Expenses | Contribution Margin 1 (CM1) |
| Growth Cost | Marketing & Customer Acquisition | Contribution Margin 2 (CM2) |
| Running Cost | Operating Expenses (fixed overheads) | EBITDA (Operating Profit) |

Firms number CM1/CM2/CM3 differently. This is the common D2C layout; the founder or their CA should
confirm it.

## 2. What the data supports today (Akshmala, production)

| Figure | Source | Today |
|---|---|---|
| Gross sales, discounts, cancellations, returns/RTO, GST collected | Shopify | Available, but **stale: sync failing since 10 Dec** |
| Cost of goods sold | Shopify cost per item | Partial: 5 of 39 orders have no cost |
| Website / Offline / B2B split | Shopify tags or POS | **Not working: all 39 orders read as Website** |
| Orders, AOV, discount %, cancellation rate, repeat rate | Shopify | Available |
| RTO rate | Shopify fulfilments (30 shipments) | Partial |
| Shipping cost | Couriers | Manual entries only (courier connectors unverified, not offered in the app) |
| Payment & platform fees | Razorpay, Shopify | Not available (Razorpay is on an unmerged branch) |
| Ads | Meta, Google | Manual entries only |
| Online CAC | ads / new online customers | Available once ads are entered |
| Offline cost per order | event costs / offline orders | Needs the channel split fixed |
| Abandoned carts | Razorpay Magic Checkout | Not available |
| Cash in bank, To receive, Razorpay pending, COD pending, Amazon | Bank, Razorpay, couriers, Amazon | Not available |
| To pay, GST payable, Stock value | New forms in this work | Available once the founder enters them |

Under the "actual numbers only" rule, every "Not available" row shows exactly that, with its source.

## 3. Critical changes

1. **The P&L is restructured and renamed.** The calculation in the database is rewritten to the new
   groups. The Analytics page, the Dashboard tiles and the preview page all read its line names, so they
   change together. Numbers move between lines. Example: "Inventory Purchase" (Rs 4,737) is counted as
   an expense today and will leave the P&L for Stock Value, which raises EBITDA by that amount.
2. **A fixed account structure (groups and options) replaces today's categories for costs.** Founders
   keep adding their own sub-categories under an option ("Stall rent", "Lunch"), and those roll up.
   This settles the spec's conflict between "never create new options" and "let me add my own".
   Recommendation: keep the groups and options fixed for every brand so the totals mean the same thing.
   Make channel names, channel rules, GST rates and alert thresholds per-brand settings.
3. **Akshmala's 23 existing expenses need new homes.** Today all of their own categories sit under
   "Other variable costs", including Fixed Cost, Compliance and Inventory Purchase:

   | Today | Proposed home |
   |---|---|
   | Travel (11), Food and meals (4) | Offline events *or* Office & admin: event or not is unknown |
   | Stall Rent (1) | Marketing & Customer Acquisition / Offline events |
   | Shipping (3) | Fulfilment & Selling / Shipping |
   | Compliance (2) | Operating Expenses / Compliance & professional |
   | Fixed Cost (1) | Operating Expenses: which option is unknown |
   | Inventory Purchase (1) | Stock purchase (Accounts, not P&L) |

4. **New fields on every expense:** GST on the bill, claim GST credit, channel, event name, and
   Paid / To pay. The amount stays the cash paid. The P&L cost is the amount minus GST when credit is
   claimed. A "To pay" bill counts in the P&L when it is incurred but is not cash out until it is paid.
   Existing entries have no GST details, so they count at full amount.
5. **Stock purchases stop being expenses.** They raise Stock Value and become cost of goods sold only
   when sold. A new form records goods, inward freight, testing and pieces, and shows the landed cost
   per piece to enter in Shopify.
6. **A new Accounts page (cash basis)** needs founder inputs that don't exist yet: opening cash,
   opening stock, unpaid bills. The profit-to-cash bridge shows an explicit "Unexplained difference"
   line whenever data is missing; it is never plugged.
7. **Info popovers** read the same database row as the number they explain (the inputs come back
   with the value), so the two can never disagree.
8. **Deploy order.** Every change is an additive database migration. It must be applied to
   production **before** the new code is deployed, or the live MIS page errors.

## 4. Not fixed by this work, but blocking good numbers

- **Shopify sync on production** fails because of the Shopify app's IP allowlist. The fix (IPv4 only)
  is on `feat/razorpay-connector`, and the Railway cron is paused.
- **Channel split:** we need to know how Akshmala marks offline stall and B2B astrologer orders in
  Shopify (a tag, the POS app, or something else) to set the channel rules.
- **Matching a manual expense to a bank line** (count each payment once) needs bank import, which is on
  the unmerged branch. Until then, the warning in the expense form stays.
