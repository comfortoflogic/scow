// Run from the repository root. Each child measures only one input so the
// feedback describes that input, independent of all previously loaded tests.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type edit [3]int
type trace []edit

// Keep the parent's input immutable. A commit marker is a normal selectable
// opcode, so a descendant can exercise several successive versions.
func mutate(parent trace, rng *rand.Rand) trace {
	child := slices.Clone(parent)
	for n := 1 + rng.Intn(3); n > 0; n-- {
		item := edit{rng.Intn(21), rng.Intn(30), rng.Intn(100)}
		if len(child) == 0 {
			child = append(child, item)
			continue
		}
		i := rng.Intn(len(child))
		switch rng.Intn(4) {
		case 0:
			child = slices.Delete(child, i, i+1)
		case 1:
			child[i] = item
		case 2:
			child[i][1], child[i][2] = item[1], item[2]
		case 3:
			if len(child) < 64 {
				child = slices.Insert(child, rng.Intn(len(child)+1), item)
			}
		}
	}
	return child
}

// Use only executed source lines. Test code and hit-count changes must never
// admit a seed. File and line together identify a location in this checkout.
func newLines(path string, seen map[string]bool) (int, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	scan := bufio.NewScanner(file)
	source := ""
	added, matched := 0, 0
	for scan.Scan() {
		line := scan.Text()
		if s, ok := strings.CutPrefix(line, "SF:"); ok {
			source = filepath.ToSlash(filepath.Clean(s))
		} else if line == "end_of_record" {
			source = ""
		} else if data, ok := strings.CutPrefix(line, "DA:"); ok && strings.HasPrefix(source, "src/") && strings.HasSuffix(source, ".ts") {
			num, hits, ok := strings.Cut(data, ",")
			number, e1 := strconv.Atoi(num)
			hitCount, _, _ := strings.Cut(hits, ",")
			count, e2 := strconv.Atoi(hitCount)
			if !ok || e1 != nil || number <= 0 || e2 != nil || count < 0 {
				return 0, fmt.Errorf("invalid LCOV row %q", line)
			}
			if count == 0 {
				continue
			}
			matched++
			key := source + ":" + num
			if !seen[key] {
				seen[key] = true
				added++
			}
		}
	}
	if err := scan.Err(); err != nil {
		return 0, err
	}
	if matched == 0 {
		return 0, fmt.Errorf("no executed src/*.ts lines in %s", path)
	}
	return added, nil
}

func campaign(seed int64, runs int) error {
	if runs < 1 {
		return fmt.Errorf("runs must include at least the initial no-op")
	}
	dir, err := os.MkdirTemp("", "scow-guided-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	lcov := filepath.Join(dir, "lcov.info")
	seen := map[string]bool{}
	corpus := []trace{{}}
	rng := rand.New(rand.NewSource(seed))
	out := json.NewEncoder(os.Stdout)
	for i := 0; i < runs; i++ {
		input := trace{}
		if i > 0 {
			input = mutate(corpus[rng.Intn(len(corpus))], rng)
		}
		code, err := json.Marshal(input)
		if err != nil {
			return err
		}
		cmd := exec.Command("bun", "test", "./test/guided/transaction.test.mjs", "--coverage", "--coverage-reporter=lcov", "--coverage-dir="+dir)
		cmd.Env = append(os.Environ(), "SCOW_TRACE="+string(code))
		if result, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("seed %d iteration %d trace %s: %w\n%s", seed, i, code, err, result)
		}
		added, err := newLines(lcov, seen)
		if err != nil {
			return err
		}
		if err := os.Remove(lcov); err != nil {
			return err
		}
		if added > 0 {
			if i != 0 {
				corpus = append(corpus, input)
			}
			if err := out.Encode(map[string]any{"iteration": i, "newLines": added, "trace": input}); err != nil {
				return err
			}
		}
	}
	return out.Encode(map[string]any{"seed": seed, "runs": runs, "corpus": len(corpus), "executedLines": len(seen)})
}

func main() {
	seed := flag.Int64("seed", 20261206, "deterministic mutation seed")
	runs := flag.Int("runs", 256, "number of inputs including the initial no-op")
	flag.Parse()
	if err := campaign(*seed, *runs); err != nil {
		log.Fatal(err)
	}
}
