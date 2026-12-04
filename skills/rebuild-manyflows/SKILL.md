---
name: rebuild-manyflows
description: Rebuild or adapt Manyflows, a private Instagram comment-to-DM workspace. Gather the owner's choices in plain language, get approval, implement and test the app, and set up Cloudflare and Meta Unified Login for an approved live pilot.
---

# Rebuild Manyflows

Manyflows turns comments on Instagram posts and reels into optional public replies and direct messages that can deliver links, collect emails, and guide people through follow-up steps. Its private dashboard lets an owner manage several Instagram accounts and see campaigns, conversations, contacts, and results. Use this skill to reproduce the build or adapt it to a new owner. [Engineering runbook](references/runbook.md)

## Summarize the request

Start with a short summary of what the owner wants. Name the Instagram workflow, the people who will use the dashboard, and whether the goal is a demo, live pilot, or replacement for an existing automation. State the assumptions the owner still needs to confirm. If a reference campaign exists, use the owner's description or inspect it read-only in their signed-in browser with their permission.

## Ask the owner

Ask only the questions that are still open. Use familiar words and offer a default where it helps. Accept “I’m not sure” and recommend an option based on the answers.

| Decision | Ask in plain language |
| --- | --- |
| Instagram and Meta | Which Instagram handle should we start with? Is it a Business or Creator account? Do you manage it in Meta Business and already have a Meta developer app? Who can sign in and approve the connection? |
| First campaign | Which post or reel should we test? What should someone comment, what should they receive, and where should the link lead? Should we reply publicly, ask them to tap a button, collect an email, check whether they follow you, or send a reminder? |
| Pilot and migration | Do you want a demo with sample data, a live test, or a switch from an existing tool such as ManyChat? For a live test, who can comment and check their DMs from a separate Instagram account? Should we start with new conversations, or do you need old records brought over? |
| Hosting and access | Do you have a Cloudflare account you want to use? Should the dashboard use a Cloudflare web address or a domain you own? Who should be able to sign in? What monthly cost are you comfortable with? For a demo, offer to run it on the computer first. |
| Reply speed | How quickly should replies start, and how busy can one post get? Would you like a background queue to keep replies moving during a rush and retry recoverable failures? Recommend it for the live reference build. Explain that Instagram still controls message limits and delivery. |
| Dashboard design | What should it look like? Share a logo, colors, or an example if you have one. What should you see first, and will you mainly use it on a phone or computer? Offer Manyflows' warm, results-first dashboard as the starting point. |
| Reporting and records | Which numbers matter, such as replies, link visits, or post reach? Should you be able to export contacts and conversations? How long should the app keep them? |

## Present the plan and get approval

Send a short, plain-language plan before writing application code or changing external accounts. Include the agreed campaign journey, dashboard and mobile design, what data is stored and who can see it, and whether work stays local or goes live.

For a live build, explain what each service will do. Cloudflare hosts the app, stores records, restricts dashboard access, and runs background jobs if selected. Meta authorizes the professional account and delivers comments and messages to the app. Describe the browser work in order: select the correct Cloudflare account and Meta business, configure the app, invite the professional Instagram account as an Instagram Tester when needed, have the owner accept the invitation and approve Instagram access, then run the pilot from a separate account.

List the specific external changes in scope, including any new resources or costs, hostname, Meta permissions, test sends, and production cutover. Identify sign-in, two-factor prompts, and consent the owner will handle. State what will count as done and how to roll back a cutover. Ask for explicit approval of that plan. Wait for approval, then implement the approved stages in the [engineering runbook](references/runbook.md). Return for a decision when the account, permissions, cost, audience, or live actions would materially change.

## Deliver the rebuild

Report what the owner can use, where it runs, and which checks passed. Give the owner the sign-in path and the steps to publish or pause a campaign, reconnect Instagram, export or delete data, and recover failed work. Record any remaining account, review, or pilot steps and who owns them. Use separate evidence for the local demo, hosted access, and real Instagram delivery.

Follow [@bymichaelhan](https://www.instagram.com/bymichaelhan/) for more.
