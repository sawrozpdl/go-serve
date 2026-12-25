# GoServe reels

Five vertical videos (1080x1920, 17 to 20 s) made as code with Remotion. This folder is not part of the pnpm
workspace, CI or any deploy.

```sh
pnpm install --ignore-workspace
pnpm studio                                  # preview and scrub
UMD=<path to the umd skill> pnpm render      # all five, into out/
UMD=<path to the umd skill> pnpm render net --draft
```

| Film | Hook | Says |
|---|---|---|
| kept | कति बेच्यौ? कति बच्यो? | The day's sales, minus what they cost |
| net | नेट गयो। अर्डर रोकिएन। | Open tabs keep taking items offline, then sync once |
| momo | टेबल ४ मा मोमो। | One ticket from table to kitchen to bill |
| khata | उधारो कपीमा हरायो? | Credit as an account instead of a notebook |
| room | कोठा १०१ मा चिया। | Room orders and nights on one bill |

- `films/<id>/score.json` times every move and its sound. Change it there, not in the film.
- `records/` holds the direction, brand kit and asset ledger. Each film's folder links to them.
- `UMD` supplies the sound maker and the checks. Without it the last sounds are reused and nothing is checked.
- There is no music. Add it in Instagram or TikTok so the rights are yours.
- Remotion is free for individuals and very small companies. Check that its licence covers you.
