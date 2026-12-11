# unissued-token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/didle-lab/unissued-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/didle-lab/unissued-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Unissued reads a sealed snapshot of DeFi protocols and ranks the ones with no token yet by what a launch would be worth. The value comes from three figures in the snapshot: total value locked, its change over seven days, and how long the protocol has run without a token. Every row carries a farm plan, each step with its cost and its time. Protocols whose token already trades are listed apart and are not ranked.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
# then open out/dashboard/index.html
```

Node 22.18 or later, standard library only, no network.

---

<sub>Entered on [make.fun](https://make.fun/?ref=3w0fbnz2&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
