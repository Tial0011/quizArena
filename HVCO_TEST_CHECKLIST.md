# HVCO launch checklist

- Deploy `firestore.rules`, `firestore.indexes.json`, and the Cloud Functions; then open `/comeback` in a signed-out browser, including with `?src=class&g=...`.
- Answer all three sample questions with both correct and incorrect choices. Confirm immediate feedback, one attempt per question, the correct answer highlight, and the WhatsApp CTA link.
- Scroll through the page and leave it. Confirm `page_view`, scroll milestones, step/bottom events, question attempts, CTA clicks, and time events appear in `hvco_events` and aggregate once in that day's `hvco_stats`.
- In Admin → HVCO, verify the automatic Day 1 and date override, day filter, visitor funnel, source/group rankings, question breakdown, campaign pace/referrals, and manual group-count save/chart.
- Confirm public clients can create valid events but cannot read or modify analytics; confirm an admin can read analytics and save the Day 1 override and manual counts.
