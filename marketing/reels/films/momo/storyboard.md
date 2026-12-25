# momo

Hook: टेबल ४ मा मोमो। (Momo at table 4.)

```shots
[
 {
  "id": "s1",
  "startSec": 0,
  "endSec": 2.1,
  "mode": "2D",
  "modeReason": "a floor plan is flat",
  "claim": "One order starts here",
  "layout": "hook-over-floor",
  "camera": "still",
  "transitionOut": "tile-grows-into-ticket",
  "productLink": "the table tile is the tab",
  "payoff": "the table becomes its ticket",
  "holds": [
   {
    "from": 1.2,
    "to": 1.8,
    "why": "the hook is read"
   }
  ]
 },
 {
  "id": "s2",
  "startSec": 2.1,
  "endSec": 5.1,
  "mode": "2D",
  "modeReason": "lines to read",
  "claim": "Tap it in",
  "layout": "type-over-ticket",
  "camera": "still",
  "transitionOut": "world-drops-ticket-stays",
  "productLink": "lines print onto the ticket",
  "payoff": "same ticket, new room",
  "holds": [
   {
    "from": 4.4,
    "to": 5,
    "why": "the order is read"
   }
  ]
 },
 {
  "id": "s3",
  "startSec": 5.1,
  "endSec": 9.5,
  "mode": "blend",
  "modeReason": "the ticket hangs and swings from the rail",
  "claim": "The kitchen has it",
  "layout": "ticket-on-rail",
  "camera": "follows-ticket",
  "transitionOut": "ticket-turns-over",
  "productLink": "the ticket hangs, its clock runs, it is stamped",
  "payoff": "the back of the ticket is the bill",
  "holds": [
   {
    "from": 6.8,
    "to": 8,
    "why": "the kitchen reads the ticket"
   },
   {
    "from": 8.6,
    "to": 9.3,
    "why": "Ready is seen"
   }
  ]
 },
 {
  "id": "s4",
  "startSec": 9.5,
  "endSec": 14.2,
  "mode": "3D",
  "modeReason": "turning over is the claim: one piece of paper",
  "claim": "It is already the bill",
  "layout": "bill-both-sides",
  "camera": "still",
  "transitionOut": "receipt-prints-over",
  "productLink": "the ticket turns over",
  "payoff": "the ending is the receipt",
  "holds": [
   {
    "from": 12,
    "to": 12.7,
    "why": "the total is read"
   },
   {
    "from": 13.4,
    "to": 14.1,
    "why": "Paid is seen"
   }
  ]
 },
 {
  "id": "s5",
  "startSec": 14.2,
  "endSec": 18.0,
  "mode": "2D",
  "modeReason": "signature",
  "claim": "One order, written once",
  "layout": "receipt-foot",
  "camera": "still",
  "transitionOut": "end",
  "productLink": "the receipt signs itself",
  "payoff": "end",
  "holds": [
   {
    "from": 15.6,
    "to": 18.0,
    "why": "the offer is read"
   }
  ]
 }
]
```
