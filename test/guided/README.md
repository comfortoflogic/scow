# Coverage-guided transaction testing

Run from the repository root with Go and Bun on PATH. The driver starts with an empty transaction. It changes up to three instructions from a previously retained input, runs the program in a fresh Bun process and reads that process's LCOV file. A program joins the corpus when it executes a previously unseen TypeScript source line under `src/`. This guides the next choice of inputs. Test and harness lines do not count.

```sh
go run test/guided/campaign.go -seed 20261206 -runs 512 > observed.jsonl
cmp observed.jsonl test/guided/corpus.jsonl
```

Each instruction contains an operation number and two nonnegative operands. Operations 0–19 use the [shared mutable model](../reference-edits.mjs). Operation 20 commits and continues from the result. The driver prints the exact input on failure. Replay one retained program directly:

```sh
SCOW_TRACE="$(jq -c 'select(.iteration == 3) | .trace' test/guided/corpus.jsonl)" bun test ./test/guided/transaction.test.mjs
```

The test checks every committed state against ordinary JavaScript, verifies that the old state and untouched sibling survive, and replays and undoes the patches. The Bun 1.4.5 run passed 512 inputs. The no-op exercised 664 source lines. Nineteen further inputs added 659 lines, for 1,323 total. Repeating the seed produced the same [retained programs and counts](corpus.jsonl). Line numbers and counts depend on the source revision and Bun version. Coverage feedback here applies to valid array and record operations. Collection and paged operations have separate model tests.
