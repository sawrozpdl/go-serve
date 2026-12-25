# room

Hook: कोठा १०१ मा चिया। (Tea to room 101.)

```shots
[
 {
  "id": "s1",
  "startSec": 0,
  "endSec": 2.8,
  "mode": "2D",
  "modeReason": "the door is the room",
  "claim": "A guest wants tea",
  "layout": "hook-over-door",
  "camera": "still",
  "transitionOut": "slip-goes-under-door",
  "productLink": "the order is a slip",
  "payoff": "it leaves our side of the door",
  "holds": [
   {
    "from": 1.3,
    "to": 1.6,
    "why": "the hook is read"
   },
   {
    "from": 2.1,
    "to": 2.8,
    "why": "the slip is read"
   }
  ]
 },
 {
  "id": "s2",
  "startSec": 2.8,
  "endSec": 9.4,
  "mode": "blend",
  "modeReason": "slips lie down on the floor and slide under",
  "claim": "It all goes to the room",
  "layout": "slips-at-door",
  "camera": "still",
  "transitionOut": "door-opens",
  "productLink": "each slip adds to the bill",
  "payoff": "what went in comes out as one",
  "holds": [
   {
    "from": 4.7,
    "to": 5.4,
    "why": "dinner is read"
   },
   {
    "from": 6.8,
    "to": 7.6,
    "why": "the nights are read"
   },
   {
    "from": 8.4,
    "to": 9.4,
    "why": "the running bill is read"
   }
  ]
 },
 {
  "id": "s3",
  "startSec": 9.4,
  "endSec": 14.7,
  "mode": "3D",
  "modeReason": "the door hinges and the bill unrolls towards you",
  "claim": "One bill at checkout",
  "layout": "bill-from-doorway",
  "camera": "still",
  "transitionOut": "receipt-prints-over",
  "productLink": "paper unrolls, then is stamped",
  "payoff": "the ending is the receipt",
  "holds": [
   {
    "from": 11.4,
    "to": 12.8,
    "why": "the bill is read"
   },
   {
    "from": 13.4,
    "to": 14.6,
    "why": "Paid is seen"
   }
  ]
 },
 {
  "id": "s4",
  "startSec": 14.7,
  "endSec": 18.5,
  "mode": "2D",
  "modeReason": "signature",
  "claim": "Rooms upstairs, one bill",
  "layout": "receipt-foot",
  "camera": "still",
  "transitionOut": "end",
  "productLink": "the receipt signs itself",
  "payoff": "end",
  "holds": [
   {
    "from": 16.1,
    "to": 18.5,
    "why": "the offer is read"
   }
  ]
 }
]
```
