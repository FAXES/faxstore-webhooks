Webhooks connects FaxStore to the rest of your tools. When something happens in your store, like a paid checkout, a new account, a review or a payment dispute, it's sent straight to the URLs you choose as JSON.

Use it with Zapier, Make or n8n to add orders to a spreadsheet, put new customers on your mailing list or alert your team, all without writing code. Developers can point it at their own server and check every request with its signature.

[Install App on FaxStore](https://apps.faxstore.info/app/webhooks)

### Features

- Over 60 FaxStore events across checkouts, invoices, subscriptions, customers, products, reviews, forms, abandoned carts and Payment Protection.
- Pick events per endpoint, or send all of them.
- Send events from other apps too, like `support:ticketOpened`.
- Ready for Zapier, Make and n8n. Paste the URL from a Catch Hook, Custom webhook or Webhook node and you're done.
- Send a test using the last real event of a type, so your automation can see every field.
- Each request is signed with HMAC SHA-256 and a secret for each endpoint.
- Failed deliveries are tried 5 more times over about 10 hours, and keep going after a restart.
- A delivery log with the full request, the response, the status code and timing, filterable by endpoint, status and event.
- Send any delivery again with one click.
- Extra headers for endpoints that need an API key.
- Customer data is kept tidy. Users are sent as their id, username, email and avatar, and passwords, tokens and IP addresses are never sent.
- Pause an endpoint without deleting it.

### Good to know

- Only the store owner can manage webhooks.
- Deliveries are kept for 30 days.
- Discord webhook URLs aren't supported, as Discord only accepts messages. Use Zapier, Make or n8n to post to Discord.
