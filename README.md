[![Pump.fun Paper Sprint: Sharpest 6h Trader Wins](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/competitions/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![Rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/rajupramana370/pump-sprint-sifter/rank.svg)](https://make.fun/competitions/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![Reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/rajupramana370/pump-sprint-sifter/reward.svg)](https://make.fun/competitions/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

# Sprint Sifter

An entry for the [Pump.fun Paper Sprint: Sharpest 6h Trader Wins](https://make.fun/competitions/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe) bounty on make.fun: ten paper SOL, six frozen hours of pump.fun launches, and a finish that only pays if it beats idle cash after every fee. Sprint Sifter is built around that last clause — it would rather sit out a thousand launches than bleed fees on mediocre ones.

## How it sifts

A coin earns a buy only in its first six slots, and only once it has witnesses: the creator's opening buy stayed at or under 1 SOL, between one and six strangers are already in, the creator has not sold, outflow is still a small share of inflow, at least 2.5 SOL of real reserve backs the curve so the one-percent order ceiling permits a ticket worth its fees, and the price already sits between 1.1× and 2× of the opening print — momentum confirmed, but not already pumped past the interesting part. Pristine newborns nobody else wants are exactly what this sifter refuses.

Tickets are 0.025 SOL, two admissions per batch at most, five seats at most, one visit per mint. That rotation is sized to clear the twenty-coin round-trip guardrail while keeping total fee drag small against the right tail it is hunting.

## How it leaves

Every exit is mechanical: take profit at +10%, cut at −4%, a trailing stop that arms after a +5% peak and exits 3 points under the high-water mark, an instant exit the slot the creator sells, and a hard time stop after twenty slots. No averaging down, no second visits, no hope.

The bot is fully deterministic — no clock, no randomness, no disk, no network — so the grader's two executions produce byte-identical action logs.

## Run it

Node 22.18 or newer; type stripping handles the TypeScript, and there is nothing to install.

```sh
node main.ts
```

It speaks the `agent-fun/replay/v2` protocol over stdin and stdout: a `hello`, one `batch` per slot, a `done`, answering each batch with a single line of orders.

## Layout

- `main.ts` — boots the bot.
- `strategy.ts` — the sifter: admission silhouette, ticket sizing, exit rules.
- `vendor/makefun-bot.ts` — the kit's protocol shim, untouched.

## License

MIT, in [LICENSE](LICENSE).

---

Entering too? My referral link: https://make.fun/?ref=raju-pramana
