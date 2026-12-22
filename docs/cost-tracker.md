# Cost tracker

A private Google Sheet that records what the studio's projects cost and who paid. The script in [`tools/cost-tracker/Code.gs`](../tools/cost-tracker/Code.gs) builds and runs it.

This repo is public. Amounts, addresses and receipts go in the sheet only, never here or in a ticket.

## Set up (one person, once)

1. Create a new, private Google Sheet. Check its time zone under **File > Settings**.
2. Open **Extensions > Apps Script**.
3. Open [`Code.gs`](../tools/cost-tracker/Code.gs) on GitHub and click the **Copy raw file** button. Back in the editor, delete what is there and paste.
4. Save.
5. With `setup` selected in the toolbar, click **Run**.
6. Approve the permissions. Google warns that the app is not verified because it is your own script: choose **Advanced**, then **Go to (project name) (unsafe)**. If there are tick boxes, choose **Select all**. It needs to edit this sheet only, send email as you, run once a day and see your email address.
7. Reload the sheet. It now has `Expenses` and `Summary` tabs and a **Cost tracker** menu.
8. Share the sheet with the whole team, each person by email address, as **Editor**. Reminders go to the people it is shared with by address, not to anyone who only has the link.
9. Once the hub has its cost tracker link, set the sheet's web link on the hub's Settings page.

The daily reminder is sent from the account of whoever ran `setup`. Running `setup` again is safe: it keeps every line and adds no second daily run.

Each other member is asked to approve the script the first time they use the menu.

## Add an expense

Use **Cost tracker > Add an expense**. You can also type into the `Expenses` tab; a line the script cannot read is listed on `Summary` with its row number and left out of the totals until you fix it.

| Field | What goes in it |
|---|---|
| Date first paid | The day of the first charge, as `yyyy-mm-dd`. |
| Item | What it is. |
| Type | `subscription`, `one-off` or `per-seat`. |
| Amount (USD) | One charge. For `per-seat`, the price of one seat. |
| Seats | `per-seat` only. |
| Billed | `monthly` or `yearly`. `subscription` and `per-seat` only. |
| Project | `pickfight`, `derelict`, `match3`, `hive` or `studio-wide`. |
| Paid by | Who paid. Spell each person's name the same way every time. |
| Receipt held by | Who has the receipt. The form fills in the payer if you leave it blank. |
| Date ended | Only once it is cancelled or replaced. Not for `one-off`. |
| Notes | Anything else. |

- **Subscription**: enter it once. It is counted every month or year from the first date until the date ended.
- **Per-seat**: the same, with the amount multiplied by the seats.
- **One-off**: counted once.

A first date on the 29th, 30th or 31st falls on the last day of a shorter month, then goes back.

## Changes

- **A bill that differs from month to month**: enter each bill as a `one-off`.
- **A new price or seat count**: on the old line, set **Date ended** to the day of the first charge at the new terms. Add a new line with that day as its first date. If the old line is billed on the 29th, 30th or 31st and that day falls in a shorter month, the new line would keep the shorter day: enter that one charge as a `one-off`, and start the new line on the next charge that falls on the usual day.
- **Cancelling**: set **Date ended** on the line, on the `Expenses` tab. A charge due on that day or later is not counted. Do not delete the line, or its past payments leave the totals.

## Past expenses and receipts

- Enter past costs back to the first one paid. Each person enters what they paid. Give a subscription its original first date and every payment since is counted.
- Receipts stay private with whoever paid. The sheet only names who holds them.
- The current Claude seats are not expenses, so do not enter them. Claude seats the studio buys later are.

## Summary and reminders

The `Summary` tab shows total spent, the current monthly running cost (monthly lines plus a twelfth of the yearly ones), renewals in the next 30 days, and spend by project, person and month. `studio-wide` has its own row and is not spread over the projects.

The script rewrites the tab, so do not type in it. It updates when you edit `Expenses`, add through the form and once a day. After deleting or sorting rows, use **Cost tracker > Refresh summary**.

Once a day, around 8am, each renewal 14 days away or nearer is emailed to everyone the sheet is shared with, once. A one-off is not a renewal. A send that fails is tried again the next day. Correcting a line's item, project, payer, amount or first date after its reminder went out sends a new one. **Cost tracker > Send due reminders now** does the same on demand.

## Looking after it

- **A new version of the script**: paste it over the old one, save and run `setup` again.
- **Moving the daily reminder to someone else**: the old owner opens **Extensions > Apps Script**, clicks **Triggers** (the clock in the left sidebar) and deletes the trigger from its **⋮** menu. Then, under **Project Settings** (the gear) **> Script properties**, delete `dailyTriggerOwner`. The new person opens **Extensions > Apps Script**, chooses `setup` and clicks **Run**.

## For developers

- **Tests**: `node --test tools/cost-tracker/*.test.js`, from the repo root. Node 22 does not accept the folder on its own (`node --test tools/cost-tracker/`).
