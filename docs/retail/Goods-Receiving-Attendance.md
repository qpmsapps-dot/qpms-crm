# Goods Receiving in Reliance Retail Attendance

Goods Receiving is a separately labelled attendance class under HK. Persist it as
`HK / GOODS_RECEIVING`: existing HK state/role checks, status credits, daily caps,
AOP targets and MEPC behaviour are unchanged. Reports and Excel show a subset
column, not a third number to add to the overall total. The class is credited
only for attendance dates starting 1 December 2026.

## Release gate

1. Run the read-only SQL preflight in `supabase/verification`. All four definition
   fingerprints must match; if not, rebase the proposal rather than replacing a
   newer function. Only the subclass column, insert projections and reporting
   aggregates should change. Apply to staging before deploying the app.
2. Verify admin and HK MIS import, scoped reporting, state/store totals, Excel, and
   MEPC denial on staging. Verify zero, half and full attendance credits.
3. Deploy reviewed database change before the application that reads the new
   column. The schema proposal does not edit historical rows.
4. For the one-time recovery, select only the six reviewed committed December
   source batches containing Goods Receiving. Do not send the original workbooks
   back through import. Use the normal approved service-role environment, with
   the active attendance admin ID in `QPMS_ATTENDANCE_ADMIN_ID`. Never put service
   keys into a chat or a command line.
5. Run `node backend/scripts/reconcileDecemberGoodsReceiving.js <archive IDs>` for
   a no-write preview. Expect 14 source rows subject to exact validation. Verify
   counts/credits; then rerun with `--apply <dry-run checksum>` before the same
   ordered set of archive IDs. Recheck the confirmed receipt and scoped reports.
   It inserts one audited recovery batch with `replace:false`. Existing employee/day
   records or ambiguous source archives stop the operation rather than replacing
   anything. Original archives, October/November and AOP remain untouched.
