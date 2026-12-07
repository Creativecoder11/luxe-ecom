# Metric definitions

Published definitions behind the dashboard, `/admin/reports` and `/admin/finance`. The source is `src/modules/reports/report-definitions.ts`; keep this table in step with it.

Conventions: sales orders are orders that are not `DRAFT` and not `CANCELLED`, dated by `placedAt`. Days and months are Asia/Dhaka. Money is integer minor units (BDT). A metric with no data shows a dash, never zero or a sample.

| Metric | Definition |
|---|---|
| Gross sales | Items in sales orders at selling price before order discounts, VAT included. No delivery or COD fees. |
| Discounts | Coupon and order discounts on sales orders. |
| Returns recorded | `refundMinor` of completed returns, dated by completion. May relate to earlier orders and include VAT or delivery fees. |
| Net sales | Gross sales − discounts − returns recorded (VAT included). |
| VAT | VAT recorded on sales orders. Not reduced for returns, not a tax filing. |
| Delivery and COD fees | Fees charged to customers on sales orders. |
| Order value | Order totals = gross sales − discounts + delivery and COD fees, before returns. The dashboard card "Gross sales" shows this figure. |
| Orders, average order value | Number of sales orders; order value ÷ orders. |
| Product revenue | Order line totals after discounts, VAT included, before returns. |
| Estimated gross profit | Product revenue − VAT − unit cost × units (moving weighted average cost saved on the line, D-016). Lines without a cost are excluded and counted. Not net profit. |
| Cancellation rate | Cancelled ÷ (sales orders + cancelled). |
| Orders with a known source | Website sales orders whose visitor came from a campaign link or another website in the 30 days before ordering; the last one counts for the whole order. Advertising cost is not recorded. |
| Till sales, receipts, refunds, cash difference | POS sales completed in the period before refunds; their number; refunds paid from a till; counted − expected cash of closed shifts. |
| Wholesale orders and value, owed by accounts | Wholesale sales orders by order date; sum of account balances now. |
| Commissions accrued, paid | Recorded in the period and not reversed; marked as paid in the period. |
| Work orders, produced, rejected, reject rate, production cost | Completed in the period; rejected ÷ (produced + rejected); material plus entered other cost. |
| Shipments, landed cost, costs without a rate, LCs expiring | Trade shipments created in the period; costs converted with each shipment's rate, goods not included; costs left out for lack of a rate; LCs expired or within 30 days. |
| Supplier figures | Placed orders only: received ÷ ordered units; fully received by the expected day (Dhaka) ÷ fully received orders with one; placing to last receipt. |
| Units on hand, reserved | Physical units now; units held for open orders now. |
| Stock value | Units on hand × current moving weighted average cost. Uncosted units are excluded and counted. |
| Out of stock, low stock | Active tracked variants with available ≤ 0; available above 0 and at or below the reorder level. |
| Shipments | Parcels booked in the period, not cancelled. |
| Courier success, RTO rate | Delivered, or returning/returned, ÷ (delivered + failed + returning/returned). A parcel in an exception counts under its earlier status. |
| Return rate | Delivered orders with a completed return ÷ delivered orders, by order date. |
| Average days to deliver | Booking to delivery, delivered parcels. No courier time target is configured. |
| COD outstanding | Payments `COD_COLLECTION_PENDING` and `COD_COLLECTED` now. |
| COD collected, remitted | COD payments by `collectedAt`; by `remittedAt`. |
| Courier charges | Charges recorded in the period, voided ones excluded. |
| Leads, lead win rate | Leads created in the period by stage now; won ÷ (won + lost). |
| First response, on time | Ticket creation to first staff reply (clock hours); answered by due time ÷ (answered + open and overdue). |
| Follow-up completion | Completed ÷ due in the period, cancelled excluded. |
| Repeat buyer rate | Customers with a sales order in the period and at least two up to its end ÷ customers with one in the period. |
| Ticket resolution | Creation to resolution, tickets resolved in the period. |
| Purchases received | Goods receipt quantity × purchase unit cost, by receipt date. Not supplier payments. |
| Expenses | Non-voided expenses by date spent. |
| Refunds paid | Refunds with status `SUCCEEDED`, by completion. |

The agent filter is the staff member who entered the order (first order history row) or the assignee of leads, follow-ups and tickets. Finance figures are operational records: not net profit, not formal accounts and not a tax return.
