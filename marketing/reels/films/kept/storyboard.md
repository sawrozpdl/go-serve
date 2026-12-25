# kept

Hook: कति बेच्यौ? कति बच्यो? (How much did you sell? How much was left?)

```shots
[
 {
  "id": "s1",
  "startSec": 0,
  "endSec": 3,
  "mode": "2D",
  "modeReason": "a question needs to be read",
  "claim": "Sales are not what you keep",
  "layout": "hook-over-strip",
  "camera": "still",
  "transitionOut": "type-lifts-to-show-total",
  "productLink": "the paper feeds like a receipt",
  "payoff": "the blank strip becomes the day",
  "holds": [
   {
    "from": 2,
    "to": 3,
    "why": "the question is read"
   }
  ]
 },
 {
  "id": "s2",
  "startSec": 3,
  "endSec": 10,
  "mode": "blend",
  "modeReason": "the pieces fall towards the viewer because the money really leaves",
  "claim": "Costs take most of it",
  "layout": "total-over-strip",
  "camera": "still",
  "transitionOut": "stub-grows-into-ground",
  "productLink": "costs tear off along the perforation, to scale",
  "payoff": "what is left becomes the page",
  "holds": [
   {
    "from": 4.2,
    "to": 5,
    "why": "the four amounts are read"
   },
   {
    "from": 8.9,
    "to": 9.7,
    "why": "what is left is seen"
   }
  ]
 },
 {
  "id": "s3",
  "startSec": 10,
  "endSec": 13.3,
  "mode": "2D",
  "modeReason": "one number",
  "claim": "You kept Rs 3,840",
  "layout": "number-alone",
  "camera": "still",
  "transitionOut": "type-lifts-for-finding",
  "productLink": "the number is carried from the stub",
  "payoff": "from what happened to why",
  "holds": [
   {
    "from": 11.5,
    "to": 13,
    "why": "the number is read"
   }
  ]
 },
 {
  "id": "s4",
  "startSec": 13.3,
  "endSec": 16.8,
  "mode": "2D",
  "modeReason": "facts to read",
  "claim": "It finds what eats your margin",
  "layout": "type-over-docket",
  "camera": "still",
  "transitionOut": "receipt-prints-over",
  "productLink": "a finding arrives as a docket and is stamped",
  "payoff": "the ending is the receipt",
  "holds": [
   {
    "from": 15.4,
    "to": 16.3,
    "why": "the finding is read"
   }
  ]
 },
 {
  "id": "s5",
  "startSec": 16.8,
  "endSec": 19.67,
  "mode": "2D",
  "modeReason": "signature",
  "claim": "Know what you kept",
  "layout": "receipt-foot",
  "camera": "still",
  "transitionOut": "end",
  "productLink": "the receipt signs itself",
  "payoff": "end",
  "holds": [
   {
    "from": 17.6,
    "to": 19.67,
    "why": "the offer is read"
   }
  ]
 }
]
```
