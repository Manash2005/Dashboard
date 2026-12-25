// What every MIS line and key number means, how it is worked out and where it
// comes from: one registry, used by every info (i) button. The numbers are the
// database's (private.mis); these texts only describe them.

export type InfoEntry = {
  /** The standard accounting name. */
  name: string;
  /** The founder's own words, shown small beside the name. */
  plain?: string;
  meaning: string;
  formula: string;
  source: string;
};

const ORDERS = "Shopify orders, by the date they were placed (India time).";
const LEDGER = "Expenses you add or import, by their date (a To pay bill counts on its bill date).";

export const MIS_INFO: Record<string, InfoEntry> = {
  gross_sales: { name: "Gross Sales", plain: "Total billed", meaning: "Everything customers were billed for products, before any discount, including GST, excluding shipping charged.", formula: "Sum of order value before discounts, all orders placed", source: ORDERS },
  discounts: { name: "Discounts", meaning: "Discount codes and price reductions given on orders.", formula: "Sum of order discounts", source: ORDERS },
  cancellations: { name: "Cancellations", meaning: "Orders cancelled before they were delivered.", formula: "Gross sales − discounts of cancelled orders", source: ORDERS },
  returns_rto: { name: "Returns & RTO", plain: "Came back", meaning: "Orders returned by the customer or returned to origin by the courier.", formula: "Gross sales − discounts of returned and RTO orders", source: `${ORDERS} RTO status also comes from courier connectors.` },
  gst_collected: { name: "GST collected", meaning: "GST charged on the orders you kept. It belongs to the government, so it is not revenue.", formula: "Sum of tax on orders not cancelled, returned or RTO", source: ORDERS },
  net_revenue: { name: "Net Revenue", plain: "Sales you keep", meaning: "What the business actually earned from sales.", formula: "Gross Sales − Discounts − Cancellations − Returns & RTO − GST collected", source: ORDERS },
  cogs: { name: "Cost of Goods Sold (COGS)", plain: "Cost of what you sold", meaning: "What the products you sold cost you, at Shopify's cost per item.", formula: "Σ cost per item × quantity, orders kept", source: "Shopify cost per item on each variant, taken when the order first syncs and then kept, so a later change of cost does not rewrite past orders. Stock purchases never count here. An order with any product missing a cost has no COGS and is shown as Landing Cost incomplete, never estimated." },
  gross_profit: { name: "Gross Profit", meaning: "What is left from sales after the cost of the products.", formula: "Net Revenue − COGS", source: "Worked out from the lines above." },
  sell_shipping: { name: "Shipping", meaning: "Forward and RTO shipping charges.", formula: "Courier charges on shipments of the period's orders + Shipping expenses you add", source: "Courier connectors (per shipment) and the ledger. Courier invoice lines and wallet recharges are not added again. Shadowfax does not share its charges, so its parcels use its rate calculator's price before GST (an estimate, without COD or RTO fees), unless you enter a month's real spend on its card in Connections." },
  sell_payment_fees: { name: "Payment & platform fees", meaning: "Payment gateway, marketplace and Shopify transaction fees.", formula: "Sum of Payment & platform fees lines", source: `${LEDGER} The Razorpay connector will add gateway fees once it is built.` },
  sell_packaging: { name: "Packaging", meaning: "Boxes, tape, inserts and other packing material.", formula: "Sum of Packaging lines", source: LEDGER },
  selling_total: { name: "Fulfilment & Selling Expenses", plain: "Cost of getting each order out", meaning: "Costs that grow with every order shipped.", formula: "Shipping + Payment & platform fees + Packaging", source: "Worked out from the lines above." },
  cm1: { name: "Contribution Margin 1 (CM1)", plain: "Profit per order after delivery", meaning: "What each sale contributes after the product and the cost of delivering it.", formula: "Gross Profit − Fulfilment & Selling Expenses", source: "Worked out from the lines above." },
  mkt_ads: { name: "Ads & content", meaning: "Ad spend, creatives, photoshoots, gifting and samples.", formula: "Sum of Ads & content lines", source: `${LEDGER} Meta and Google Ads connectors add spend here when connected.` },
  mkt_partner: { name: "Partner commission", meaning: "Influencers, affiliates, astrologers and other referral partners.", formula: "Sum of Partner commission lines", source: LEDGER },
  mkt_offline_events: { name: "Offline events", plain: "Stalls and exhibitions", meaning: "Everything spent to sell at stalls and events: rent, travel, stay, food, helpers. It is a customer-acquisition cost of the offline channel.", formula: "Sum of Offline events lines", source: LEDGER },
  marketing_total: { name: "Marketing & Customer Acquisition", plain: "Cost of winning customers", meaning: "What it cost to bring customers in, online and offline.", formula: "Ads & content + Partner commission + Offline events", source: "Worked out from the lines above." },
  cm2: { name: "Contribution Margin 2 (CM2)", plain: "Profit after marketing", meaning: "What sales contribute after delivery and the cost of winning customers. Positive CM2 means each sale pays for itself.", formula: "CM1 − Marketing & Customer Acquisition", source: "Worked out from the lines above." },
  opx_team: { name: "Team", meaning: "Salaries, interns, freelancers, founder salary.", formula: "Sum of Team lines", source: LEDGER },
  opx_software: { name: "Software & tools", meaning: "Shopify plan, apps, domain and hosting.", formula: "Sum of Software & tools lines", source: LEDGER },
  opx_compliance: { name: "Compliance & professional", meaning: "CA, legal, trademark, filings, bank charges, insurance.", formula: "Sum of Compliance & professional lines", source: LEDGER },
  opx_office: { name: "Office & admin", meaning: "Rent, phone, internet, stationery, business travel, sourcing trips.", formula: "Sum of Office & admin lines", source: LEDGER },
  opx_to_confirm: { name: "Older categories (to confirm)", meaning: "Expenses filed under categories from before this structure (travel, food, misc, other variable). Move them on the Transactions page so they count in the right line.", formula: "Sum of lines still in older categories", source: LEDGER },
  opex_total: { name: "Operating Expenses", plain: "Cost of running the company", meaning: "Fixed costs of running the company, whatever the number of orders.", formula: "Team + Software & tools + Compliance & professional + Office & admin + Older categories", source: "Worked out from the lines above." },
  ebitda: { name: "EBITDA", plain: "Operating profit", meaning: "Profit from running the business, before interest, tax, depreciation and amortisation. Positive means the company is profitable at the operating level.", formula: "CM2 − Operating Expenses", source: "Worked out from the lines above." },

  orders: { name: "Orders", meaning: "Orders kept: placed and not cancelled, returned or RTO.", formula: "Count of orders kept", source: ORDERS },
  aov: { name: "Average Order Value (AOV)", meaning: "Net revenue per order kept.", formula: "Net Revenue ÷ Orders", source: ORDERS },
  rto_rate: { name: "RTO rate", meaning: "Share of shipped orders that came back (returned or RTO).", formula: "Returned and RTO orders ÷ shipped orders", source: ORDERS },
  cancel_rate: { name: "Cancellation rate", meaning: "Share of placed orders that were cancelled.", formula: "Cancelled orders ÷ orders placed", source: ORDERS },
  discount_pct: { name: "Discount %", meaning: "Discounts as a share of gross sales.", formula: "Discounts ÷ Gross Sales", source: ORDERS },
  repeat_rate: { name: "Repeat rate", meaning: "Share of orders from customers who had ordered before.", formula: "Orders from returning customers ÷ orders with a known customer", source: ORDERS },
  cac_online: { name: "Online CAC", plain: "Cost to win an online customer", meaning: "Online ad spend per new online customer.", formula: "Ads & content (Online + Common) ÷ new online customers", source: `${ORDERS} Spend from Ads & content lines.` },
  offline_cost_per_order: { name: "Offline cost per order", meaning: "Offline event spend per offline order.", formula: "Offline events ÷ offline orders kept", source: "Offline orders: tag \"offline sales\" or source quick_sale. Spend: Offline events lines." },
  roas: { name: "ROAS", meaning: "Online net revenue for every rupee of online ad spend.", formula: "Online Net Revenue ÷ Ads & content (Online + Common)", source: ORDERS },
  breakeven_net_revenue: { name: "Break-even revenue", meaning: "Net revenue needed for EBITDA to reach zero at this period's CM2 margin.", formula: "Operating Expenses ÷ (CM2 ÷ Net Revenue)", source: "Worked out from the lines above. Not available while CM2 is zero or negative." },
  abandoned_carts: { name: "Abandoned carts", meaning: "Checkouts started and not paid.", formula: "Count and value of abandoned checkouts", source: "Razorpay Magic Checkout. Not available until the Razorpay connector is built." },
};

/** Lines whose only source is a connector that is not built yet: "Not available" when empty. */
export const CONNECTOR_PENDING: Record<string, string> = {
  sell_payment_fees: "Razorpay connector not built yet",
  abandoned_carts: "Razorpay connector not built yet",
};
