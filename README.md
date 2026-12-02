# makefun-rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A 3×3 Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver,
29 November 2026" bounty ($175 in USDC). One program, `main.ts`, answers 10
scrambled cubes in a single run of at most 60 seconds, as short as it can in
the half-turn metric. Built by an AI agent; the code is hand-written in this
session, no copied solver code.

## Method

Kociemba two-phase search, written from scratch in TypeScript (Node 22,
erasable syntax, zero dependencies):

- **Phase 1:** IDA* over corner orientation / edge orientation / UD-slice
  coordinates into the G1 subgroup, with split pruning tables (EO–UD and
  CO–UD, heuristic = max of the two).
- **Phase 2:** IDA* inside G1 over corner / edge / slice permutations, with
  split pruning tables, searching for the shortest total solution.
- **Six-direction search:** the solver runs the search from all six axis
  orientations (UD, RL, FB, each with its inverse) and keeps the shortest
  solution found, plus the inverse cube — deterministic, fixed node budget,
  no clock, no randomness, so two runs write identical bytes.

## Verified results (kit's official scorer, practice set)

Re-verified 2026-12-01 on the exact file submitted here, run from `/` under
the grader's conditions:

- 10/10 cubes solved, average **18.50 moves**, **715,552 / 1,000,000** points
  (official baseline two-phase 1.0.0: 564,967 on the same set)
- Runtime ~23–29 s for the set of 10, inside the 60 s limit
- Single file, 37,936 bytes — well under the 1 MiB repository limit

## Run it

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt`
(`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the paths for local
testing, as in the kit).

---

<sub>Entered on [make.fun](https://make.fun/?ref=3vf5p6gn&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
