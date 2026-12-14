// Command heimdall wraps jobs with start/success/fail pings and optional age-encrypted bundles.
package main

import (
	"os"

	"github.com/mike503/heimdall/internal/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
