# Worst-case data

Shows any page of the portal with made-up data, to see what breaks. It runs only
with `npm run dev`; nothing here is included in a production build.

## Use

Start the app with `npm run dev`, then add `?data=` to any address:

| Address | Shows |
| --- | --- |
| `?data=demo` | Ordinary data |
| `?data=worst` | Long names, huge and tiny amounts, missing fields, emoji, other scripts |
| `?data=empty` | No records |
| `?data=one` | One of everything |
| `?data=many` | 1,000 rows per table |
| `?data=live` | Turns it off |

Add `&as=staff` to see the portal as an employee, or `&as=admin` to go back.
The bar at the bottom of the page switches between the same states. The choice
lasts for the browser tab.

While it is on, the app talks to a stand-in on your own machine and not to
Supabase. Your real sign-in is left alone.

## Files

- `schema.mjs` reads tables and columns from `types.ts` and the migrations.
- `rows.mjs` fills the columns. Change the data here.
- `api.mjs` answers the app's requests.
- `shim.js` runs in the browser: it redirects requests and draws the bar.
- `plugin.mjs` connects it to Vite.

## Limits

Rows are filled column by column, so figures on a page may not add up and a
combination may appear that the real database would refuse. Before treating a
result as a bug, check that the real table allows it. Saving, emails and
database rules are not tested. SMS is answered here too: nothing is sent, and
the Termii balance and sender names are made up.
