# net

Hook: नेट गयो। अर्डर रोकिएन। (The net went. Orders didn't stop.)

```shots
[
 {
  "id": "s1",
  "startSec": 0,
  "endSec": 2.8,
  "mode": "2D",
  "modeReason": "the break must be plain",
  "claim": "The net goes",
  "layout": "hook-over-wire",
  "camera": "still",
  "transitionOut": "wire-breaks-ground-goes-dark",
  "productLink": "the wire is the connection",
  "payoff": "lights out, same place",
  "holds": [
   {
    "from": 1.2,
    "to": 2.6,
    "why": "the hook is read"
   }
  ]
 },
 {
  "id": "s2",
  "startSec": 2.8,
  "endSec": 9.2,
  "mode": "blend",
  "modeReason": "dockets hang and swing in front of the broken wire",
  "claim": "Open tabs keep taking items",
  "layout": "dockets-over-phone",
  "camera": "still",
  "transitionOut": "wire-rejoins-light-climbs",
  "productLink": "each tap makes a docket that waits at the break",
  "payoff": "the wait ends",
  "holds": [
   {
    "from": 4.7,
    "to": 5.3,
    "why": "first docket is read"
   },
   {
    "from": 6.2,
    "to": 6.7,
    "why": "second docket is read"
   },
   {
    "from": 7.6,
    "to": 9.1,
    "why": "the three waiting dockets are counted"
   }
  ]
 },
 {
  "id": "s3",
  "startSec": 9.2,
  "endSec": 13.8,
  "mode": "blend",
  "modeReason": "dockets ride up the wire to the rail",
  "claim": "Each one is sent once",
  "layout": "rail-over-phone",
  "camera": "still",
  "transitionOut": "receipt-prints-over",
  "productLink": "dockets hang on the kitchen rail",
  "payoff": "the ending is the receipt",
  "holds": [
   {
    "from": 12.2,
    "to": 13.7,
    "why": "the rail is read against the phone"
   }
  ]
 },
 {
  "id": "s4",
  "startSec": 13.8,
  "endSec": 17.67,
  "mode": "2D",
  "modeReason": "signature",
  "claim": "The net can go, orders don’t",
  "layout": "receipt-foot",
  "camera": "still",
  "transitionOut": "end",
  "productLink": "the receipt signs itself",
  "payoff": "end",
  "holds": [
   {
    "from": 15.2,
    "to": 17.67,
    "why": "the offer and the limit are read"
   }
  ]
 }
]
```
