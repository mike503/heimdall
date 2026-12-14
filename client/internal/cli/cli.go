// Package cli implements the heimdall command-line interface.
package cli

import (
	"errors"
	"flag"
	"fmt"
	"os"

	"github.com/mike503/heimdall/internal/bundle"
	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/doctor"
	"github.com/mike503/heimdall/internal/nonce"
	"github.com/mike503/heimdall/internal/paths"
	"github.com/mike503/heimdall/internal/ping"
	"github.com/mike503/heimdall/internal/run"
	"github.com/mike503/heimdall/internal/spool"
)

const usage = `heimdall — host job harness (ping / wrap commands / bundles)

No admin features — checks, tokens, and schedules are managed in the
home dashboard (which talks to the Worker admin API).

Usage:
  heimdall [flags] <command> [args]

Commands:
  run       wrap a command: start → exec → end ping
  ping      send a start|end event for a check
  bundle    tar+compress+age-encrypt+upload a run directory
  doctor    connectivity, host token, clock skew, spool, age recipient
  version   print version
  help      show this help

Flags:
  --config PATH   config file (default: $HEIMDALL_CONFIG, then ~/.config/heimdall/config.env)
  --host NAME     host label (default: $HEIMDALL_HOST, else auto-detected hostname)
  -v, --verbose   verbose output
  -h, --help      show this help

Environment:
  HEIMDALL_ENDPOINT   https://ping.example.com
  HEIMDALL_HOST       optional host label; if unset, uses the machine hostname
  HEIMDALL_TOKEN      host bearer token (must allow the host you send)

Examples:
  heimdall run --check laptop-nightly-backup --warn-codes 1 -- /usr/local/bin/backup.sh
  heimdall run --host laptop --check smoke-test -- true
  heimdall ping start --check smoke-test
  heimdall ping end --check smoke-test --nonce <v7> --outcome success --result 0
  heimdall bundle --dir ./run --check smoke-test --nonce <v7>
  heimdall doctor
`

// Version is set via -ldflags at build time.
var Version = "dev"

// Options are global CLI flags.
type Options struct {
	ConfigPath string
	Host       string
	Verbose    bool
}

// Run parses args and dispatches a command. Returns a process exit code.
func Run(args []string) int {
	var opts Options
	fs := newFlags("heimdall", &opts)
	if code, ok := parse(fs, args); !ok {
		return code
	}
	if fs.NArg() == 0 {
		fmt.Fprint(os.Stderr, usage)
		return 2
	}
	cmd, rest := fs.Arg(0), fs.Args()[1:]

	switch cmd {
	case "help":
		fmt.Fprint(os.Stdout, usage)
		return 0
	case "version":
		fmt.Println(Version)
		return 0
	case "run":
		return cmdRun(opts, rest)
	case "ping":
		return cmdPing(opts, rest)
	case "bundle":
		return cmdBundle(opts, rest)
	case "doctor":
		return cmdDoctor(opts, rest)
	case "checks", "admin":
		fmt.Fprintf(os.Stderr, "heimdall: %q is not a client command — manage checks in the dashboard\n", cmd)
		return 2
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n%s", cmd, usage)
		return 2
	}
}

// newFlags returns a flag set that also accepts the global flags, so they work
// before or after the command.
func newFlags(name string, opts *Options) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&opts.ConfigPath, "config", opts.ConfigPath, "path to config.env")
	fs.StringVar(&opts.Host, "host", opts.Host, "host label (overrides env / auto-detect)")
	fs.BoolVar(&opts.Verbose, "verbose", opts.Verbose, "verbose output")
	fs.BoolVar(&opts.Verbose, "v", opts.Verbose, "verbose output")
	return fs
}

// parse reports ok=false with the exit code when the command should stop.
func parse(fs *flag.FlagSet, args []string) (code int, ok bool) {
	if fs.Name() == "heimdall" {
		fs.Usage = func() { fmt.Fprint(os.Stderr, usage) }
	}
	switch err := fs.Parse(args); {
	case errors.Is(err, flag.ErrHelp):
		return 0, false
	case err != nil:
		return 2, false
	}
	return 0, true
}

func loadConfig(opts Options) (*config.Config, error) {
	path, err := config.ResolvePath(opts.ConfigPath)
	if err != nil {
		return nil, err
	}
	cfg, err := config.Load(path)
	if err != nil {
		return nil, err
	}
	cfg.ApplyHostOverride(opts.Host)
	return cfg, nil
}

func cmdRun(opts Options, args []string) int {
	fs := newFlags("run", &opts)
	check := fs.String("check", "", "check slug")
	warnCodes := fs.String("warn-codes", "", "comma-separated exit codes treated as warn")
	timeout := fs.String("timeout", "6h", "run timeout")
	summary := fs.String("summary", "", "summary on end ping")
	bundleMode := fs.String("bundle", "auto", "run-log upload: auto (when an age recipient is set) | never")
	if code, ok := parse(fs, args); !ok {
		return code
	}
	rest := fs.Args()
	if *check == "" || len(rest) == 0 {
		fmt.Fprintln(os.Stderr, "usage: heimdall run --check <slug> [flags] -- <command> [args...]")
		return 2
	}
	if *bundleMode != "auto" && *bundleMode != "never" {
		fmt.Fprintf(os.Stderr, "heimdall: --bundle must be auto or never, got %q\n", *bundleMode)
		return 2
	}
	to, err := run.ParseTimeout(*timeout)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: bad --timeout: %v\n", err)
		return 2
	}
	codes, err := run.ParseWarnCodes(*warnCodes)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: --warn-codes: %v\n", err)
		return 2
	}
	cfg, err := loadConfig(opts)
	if err != nil {
		// A monitoring misconfiguration must not stop the job itself.
		fmt.Fprintf(os.Stderr, "heimdall: RUNNING UNMONITORED: %v\n", err)
		return run.Passthrough(rest, to)
	}
	return run.Execute(cfg, run.Options{
		Check:     *check,
		WarnCodes: codes,
		Timeout:   to,
		Summary:   *summary,
		Args:      rest,
		Verbose:   opts.Verbose,
		Bundle:    *bundleMode,
	})
}

func cmdBundle(opts Options, args []string) int {
	fs := newFlags("bundle", &opts)
	dir := fs.String("dir", "", "run directory to pack (run.log and any other files)")
	check := fs.String("check", "", "check slug")
	nonceFlag := fs.String("nonce", "", "run nonce (UUID v7)")
	outcome := fs.String("outcome", "", "optional outcome for manifest")
	result := fs.Int("result", 0, "optional exit code for manifest")
	summary := fs.String("summary", "", "optional summary")
	if code, ok := parse(fs, args); !ok {
		return code
	}
	if *dir == "" || *check == "" || *nonceFlag == "" {
		fmt.Fprintln(os.Stderr, "usage: heimdall bundle --dir <run-dir> --check <slug> --nonce <v7> [--host …]")
		return 2
	}
	cfg, err := loadConfig(opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: %v\n", err)
		return 1
	}
	bopts := bundle.Options{
		Dir:     *dir,
		Check:   *check,
		Host:    cfg.Host,
		Nonce:   *nonceFlag,
		Outcome: *outcome,
		Summary: *summary,
	}
	if *outcome != "" {
		bopts.Result = result
	}
	digest, err := bundle.PackAndUpload(cfg, bopts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall bundle: %v\n", err)
		return 1
	}
	if opts.Verbose {
		fmt.Fprintf(os.Stderr, "uploaded run_id=%s sha256=%s\n", bundle.RunID(cfg.Host, *nonceFlag), digest)
	}
	fmt.Println(digest)
	return 0
}

func cmdDoctor(opts Options, args []string) int {
	fs := newFlags("doctor", &opts)
	if code, ok := parse(fs, args); !ok {
		return code
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "usage: heimdall doctor [--host …]")
		return 2
	}
	cfg, err := loadConfig(opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: %v\n", err)
		return 1
	}
	return doctor.Run(cfg, opts.Verbose)
}

func cmdPing(opts Options, args []string) int {
	const pingUsage = "usage: heimdall ping start|end --check <slug> [--host …] [--nonce …] [--outcome …]"
	lead := newFlags("ping", &opts)
	if code, ok := parse(lead, args); !ok {
		return code
	}
	if lead.NArg() == 0 {
		fmt.Fprintln(os.Stderr, pingUsage)
		return 2
	}
	phase := lead.Arg(0)
	if phase != "start" && phase != "end" {
		fmt.Fprintf(os.Stderr, "phase must be start or end, got %q\n", phase)
		return 2
	}

	fs := newFlags("ping "+phase, &opts)
	check := fs.String("check", "", "check slug")
	nonceFlag := fs.String("nonce", "", "run nonce (UUID v7); generated for start if empty")
	outcome := fs.String("outcome", "", "success|warn|error (required for end)")
	result := fs.Int("result", 0, "exit code (end)")
	summary := fs.String("summary", "", "one-line summary")
	if code, ok := parse(fs, lead.Args()[1:]); !ok {
		return code
	}
	if *check == "" || fs.NArg() != 0 {
		fmt.Fprintln(os.Stderr, pingUsage)
		return 2
	}
	if phase == "end" && *outcome == "" {
		fmt.Fprintln(os.Stderr, "--outcome required for end (success|warn|error)")
		return 2
	}

	cfg, err := loadConfig(opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: %v\n", err)
		return 1
	}

	n := *nonceFlag
	if n == "" {
		if phase == "end" {
			fmt.Fprintln(os.Stderr, "--nonce required for end (reuse the start nonce)")
			return 2
		}
		n, err = nonce.New()
		if err != nil {
			fmt.Fprintf(os.Stderr, "heimdall: nonce: %v\n", err)
			return 1
		}
		fmt.Println(n)
	}

	ev := ping.Event{
		Check:   *check,
		Host:    cfg.Host,
		Nonce:   n,
		Phase:   phase,
		Outcome: *outcome,
		Summary: *summary,
	}
	if phase == "end" {
		ev.Result = result
	}

	spoolDir, err := paths.SpoolDir(cfg.SpoolDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: spool: %v\n", err)
		return 1
	}
	if opts.Verbose {
		fmt.Fprintf(os.Stderr, "heimdall: host=%s endpoint=%s\n", cfg.Host, cfg.Endpoint)
	}
	client := &ping.Client{Endpoint: cfg.Endpoint, Token: cfg.Token}
	dr, err := spool.Deliver(client, ev, spoolDir)
	if err != nil {
		if dr.Spooled && !ping.IsAuth(err) {
			fmt.Fprintf(os.Stderr, "heimdall ping: %v (host=%s)\n", err, cfg.Host)
			return 0
		}
		fmt.Fprintf(os.Stderr, "heimdall ping: %v (host=%s)\n", err, cfg.Host)
		return 1
	}
	if opts.Verbose && dr.Response != nil {
		fmt.Fprintf(os.Stderr, "ok id=%d check=%s host=%s nonce=%s\n",
			dr.Response.ID, dr.Response.Check, dr.Response.Host, dr.Response.Nonce)
	}
	return 0
}
