package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/repository"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func main() {
	output := strings.TrimSpace(os.Getenv("OPENAI_OAUTH_PROBE_OUTPUT"))
	if output == "" {
		fmt.Fprintln(os.Stderr, "probe output environment is required")
		os.Exit(2)
	}
	if _, err := os.Stat(output); err == nil {
		fmt.Fprintln(os.Stderr, "probe output already exists")
		os.Exit(2)
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024), 16*1024)
	if !scanner.Scan() {
		fmt.Fprintln(os.Stderr, "one credential line is required on stdin")
		os.Exit(2)
	}
	input := scanner.Text()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	svc := service.NewOpenAIOAuthService(nil, repository.NewOpenAIOAuthClient())
	defer svc.Stop()
	result, err := svc.GenerateBatchOAuthJSON(ctx, input, nil)
	input = ""
	if err != nil {
		fmt.Fprintln(os.Stderr, "probe failed")
		os.Exit(1)
	}
	if result.Succeeded != 1 || len(result.Successes) != 1 {
		code := "unknown"
		if len(result.Failures) > 0 {
			code = result.Failures[0].Code
		}
		fmt.Fprintf(os.Stderr, "probe completed without JSON: code=%s\n", code)
		os.Exit(1)
	}
	payload, err := json.MarshalIndent(result.Successes[0].Data, "", "  ")
	if err != nil {
		panic(err)
	}
	payload = append(payload, '\n')
	if err := os.WriteFile(output, payload, 0o600); err != nil {
		panic(err)
	}
	fmt.Printf("oauth json generated: %s (%d bytes)\n", output, len(payload))
}
