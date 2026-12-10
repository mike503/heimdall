// Package cli implements the heimdall command-line interface.
package cli

import (
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/mike503/heimdall/internal/bundle"
	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/doctor"
	"github.com/mike503/heimdall/internal/nonce"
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
	cmd, flagArgs, cmdArgs := splitArgs(args)

	fs := flag.NewFlagSet("heimdall", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)

	configPath := fs.String("config", "", "path to config.env")
	host := fs.String("host", "", "host label (overrides env / auto-detect)")
	verbose := fs.Bool("verbose", false, "verbose output")
	vShort := fs.Bool("v", false, "verbose output")
	help := fs.Bool("help", false, "show help")
	hShort := fs.Bool("h", false, "show help")

	fs.Usage = func() { fmt.Fprint(os.Stderr, usage) }

	if err := fs.Parse(flagArgs); err != nil {
		return 2
	}
	if *help || *hShort || cmd == "" || cmd == "help" || cmd == "--help" {
		if cmd == "" && !*help && !*hShort {
			fmt.Fprint(os.Stderr, usage)
			return 2
		}
		fmt.Fprint(os.Stdout, usage)
		return 0
	}

	opts := Options{
		ConfigPath: *configPath,
		Host:       *host,
		Verbose:    *verbose || *vShort,
	}

	switch cmd {
	case "version", "--version":
		fmt.Println(Version)
		return 0
	case "run":
		return cmdRun(opts, cmdArgs)
	case "ping":
		return cmdPing(opts, cmdArgs)
	case "bundle":
		return cmdBundle(opts, cmdArgs)
	case "doctor":
		return cmdDoctor(opts, cmdArgs)
	case "checks", "admin":
		fmt.Fprintf(os.Stderr, "heimdall: %q is not a client command — manage checks in the dashboard\n", cmd)
		return 2
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n%s", cmd, usage)
		return 2
	}
}

func splitArgs(args []string) (cmd string, flagArgs, cmdArgs []string) {
	if len(args) == 0 {
		return "", nil, nil
	}

	dashDash := -1
	for i, a := range args {
		if a == "--" {
			dashDash = i
			break
		}
	}
	search := args
	var afterDD []string
	if dashDash >= 0 {
		search = args[:dashDash]
		afterDD = args[dashDash+1:]
	}

	for _, a := range search {
		if cmd == "" {
			if looksLikeFlagValue(flagArgs, a) || strings.HasPrefix(a, "-") {
				flagArgs = append(flagArgs, a)
				continue
			}
			cmd = a
			continue
		}
		if isGlobalFlag(a) || looksLikeFlagValue(flagArgs, a) {
			flagArgs = append(flagArgs, a)
			continue
		}
		cmdArgs = append(cmdArgs, a)
	}
	cmdArgs = append(cmdArgs, afterDD...)
	return cmd, flagArgs, cmdArgs
}

func isGlobalFlag(a string) bool {
	switch a {
	case "-h", "--help", "-v", "--verbose", "--config", "--host":
		return true
	}
	return strings.HasPrefix(a, "--config=") || strings.HasPrefix(a, "--host=")
}

func looksLikeFlagValue(flagArgs []string, a string) bool {
	if strings.HasPrefix(a, "-") || len(flagArgs) == 0 {
		return false
	}
	last := flagArgs[len(flagArgs)-1]
	return last == "--config" || last == "--host"
}

func loadConfig(opts Options, hostOverride string) (*config.Config, error) {
	path, err := config.ResolvePath(opts.ConfigPath)
	if err != nil {
		return nil, err
	}
	cfg, err := config.Load(path)
	if err != nil {
		return nil, err
	}
	cfg.ApplyHostOverride(opts.Host)
	cfg.ApplyHostOverride(hostOverride)
	return cfg, nil
}

func cmdRun(opts Options, args []string) int {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	check := fs.String("check", "", "check slug")
	host := fs.String("host", "", "host label override")
	warnCodes := fs.String("warn-codes", "", "comma-separated exit codes treated as warn")
	timeout := fs.String("timeout", "6h", "run timeout")
	summary := fs.String("summary", "", "summary on end ping")
	bundleMode := fs.String("bundle", "auto", "bundle upload: auto|always|never (auto when age recipient set)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	rest := fs.Args()
	if *check == "" || len(rest) == 0 {
		fmt.Fprintln(os.Stderr, "usage: heimdall run --check <slug> [flags] -- <command> [args...]")
		return 2
	}
	cfg, err := loadConfig(opts, *host)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: %v\n", err)
		return 1
	}
	to, err := run.ParseTimeout(*timeout)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: bad --timeout: %v\n", err)
		return 2
	}
	return run.Execute(cfg, run.Options{
		Check:     *check,
		WarnCodes: run.ParseWarnCodes(*warnCodes),
		Timeout:   to,
		Summary:   *summary,
		Args:      rest,
		Verbose:   opts.Verbose,
		Bundle:    *bundleMode,
	})
}

func cmdBundle(opts Options, args []string) int {
	fs := flag.NewFlagSet("bundle", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	dir := fs.String("dir", "", "run directory to pack (manifest.json + run.log + …)")
	check := fs.String("check", "", "check slug")
	host := fs.String("host", "", "host label override")
	nonceFlag := fs.String("nonce", "", "run nonce (UUID v7)")
	outcome := fs.String("outcome", "", "optional outcome for manifest")
	result := fs.Int("result", 0, "optional exit code for manifest")
	summary := fs.String("summary", "", "optional summary")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *dir == "" || *check == "" || *nonceFlag == "" {
		fmt.Fprintln(os.Stderr, "usage: heimdall bundle --dir <run-dir> --check <slug> --nonce <v7> [--host …]")
		return 2
	}
	cfg, err := loadConfig(opts, *host)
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
		r := *result
		bopts.Result = &r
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
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	host := fs.String("host", "", "host label override")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if len(fs.Args()) != 0 {
		fmt.Fprintln(os.Stderr, "usage: heimdall doctor [--host …]")
		return 2
	}
	cfg, err := loadConfig(opts, *host)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: %v\n", err)
		return 1
	}
	return doctor.Run(cfg, opts.Verbose)
}

func cmdPing(opts Options, args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: heimdall ping start|end --check <slug> [flags]")
		return 2
	}
	phase := args[0]
	if phase != "start" && phase != "end" {
		fmt.Fprintf(os.Stderr, "phase must be start or end, got %q\n", phase)
		return 2
	}

	fs := flag.NewFlagSet("ping", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	check := fs.String("check", "", "check slug")
	host := fs.String("host", "", "host label override")
	nonceFlag := fs.String("nonce", "", "run nonce (UUID v7); generated for start if empty")
	outcome := fs.String("outcome", "", "success|warn|error (required for end)")
	result := fs.Int("result", 0, "exit code (end)")
	summary := fs.String("summary", "", "one-line summary")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	if *check == "" || len(fs.Args()) != 0 {
		fmt.Fprintln(os.Stderr, "usage: heimdall ping start|end --check <slug> [--host …] [--nonce …] [--outcome …]")
		return 2
	}
	if phase == "end" && *outcome == "" {
		fmt.Fprintln(os.Stderr, "--outcome required for end (success|warn|error)")
		return 2
	}

	cfg, err := loadConfig(opts, *host)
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
		r := *result
		ev.Result = &r
	}

	spoolDir, err := spool.Dir(cfg.SpoolDir)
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
		if dr.Spooled {
			fmt.Fprintf(os.Stderr, "heimdall ping: spooled: %v (host=%s)\n", err, cfg.Host)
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
