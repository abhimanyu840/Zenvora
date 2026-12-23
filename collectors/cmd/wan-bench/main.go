package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/abhimanyu840/Zenvora/collectors/internal/wanbench"
)

func main() {
	cfg := wanbench.DefaultConfig()
	var jsonOut string

	flag.IntVar(&cfg.Flows, "flows", wanbench.DefaultFlows, "Number of synthetic NetFlow records")
	flag.IntVar(&cfg.Traps, "traps", wanbench.DefaultTraps, "Number of synthetic SNMP traps (including paired clear/recovery)")
	flag.IntVar(&cfg.ClearRecoveryPairs, "clear-pairs", wanbench.DefaultClearRecoveryPairs, "Number of paired down/clear SNMP trap transitions")
	flag.Int64Var(&cfg.Seed, "seed", wanbench.DefaultSeed, "Deterministic PRNG seed")
	flag.BoolVar(&cfg.Gzip, "gzip", true, "Enable sitebuf gzip compression (zsb1FlagGzip)")
	flag.BoolVar(&cfg.SimulateWAN, "simulate-wan", false, "Enable in-process 50ms RTT / 5% loss WAN simulator")
	flag.Int64Var(&cfg.SitebufMaxBytes, "sitebuf-max-bytes", wanbench.DefaultSitebufMaxBytes, "Maximum temporary sitebuf size in bytes")
	flag.StringVar(&jsonOut, "json-out", "", "Optional path to write secret-free JSON benchmark report")
	flag.Parse()

	rep, err := wanbench.Run(context.Background(), cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "wan-bench failed: %v\n", err)
		os.Exit(1)
	}

	if jsonOut != "" {
		if err := rep.WriteJSON(jsonOut); err != nil {
			fmt.Fprintf(os.Stderr, "wan-bench write json failed: %v\n", err)
			os.Exit(1)
		}
	}

	out, err := json.MarshalIndent(rep, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "wan-bench marshal json failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(string(out))

	if rep.Outcome != wanbench.OutcomePass {
		os.Exit(1)
	}
}
